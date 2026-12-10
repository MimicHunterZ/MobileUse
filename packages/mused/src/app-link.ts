import { randomBytes } from "node:crypto";
import { createConnection } from "node:net";
import {
  isSessionHelloParams,
  PROTOCOL_VERSION,
  SdkMethod,
  type SessionHelloParams,
  type SessionRejectParams,
  type SessionWelcomeParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import type { DeviceDiscoveryBackend, DiscoveredDevice, DiscoveredSocket } from "./adb-backend.ts";
import type { ConnectedApp, Registry } from "./registry.ts";

export interface AppLinkOptions {
  daemonVersion: string;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
}

export class AppLink {
  private readonly backend: DeviceDiscoveryBackend;
  private readonly registry: Registry;
  private readonly daemonVersion: string;
  private readonly pollIntervalMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;

  private readonly connectingKeys = new Set<string>();
  private pollTimer?: ReturnType<typeof setInterval>;
  private inflightRefresh?: Promise<void>;
  private stopped = false;

  constructor(backend: DeviceDiscoveryBackend, registry: Registry, options: AppLinkOptions) {
    this.backend = backend;
    this.registry = registry;
    this.daemonVersion = options.daemonVersion;
    this.pollIntervalMs = options.pollIntervalMs ?? 1500;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5000;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000;
  }

  public async start(): Promise<void> {
    await this.backend.cleanupStaleForwards();
    await this.refreshNow();
    if (this.pollIntervalMs > 0 && !this.stopped) {
      this.pollTimer = setInterval(() => {
        void this.refreshNow();
      }, this.pollIntervalMs);
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = undefined;
    }
    this.registry.closeAll();
    await this.backend.cleanupStaleForwards();
  }

  /** Concurrent callers share one in-flight scan so slow adb calls never pile up. */
  public refreshNow(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.inflightRefresh ??= this.scan().finally(() => {
      this.inflightRefresh = undefined;
    });
    return this.inflightRefresh;
  }

  private async scan(): Promise<void> {
    let devices: DiscoveredDevice[];
    try {
      devices = await this.backend.listDevices();
    } catch {
      // adb hiccup: keep the last known device list instead of dropping every device.
      return;
    }
    if (this.stopped) return;
    this.registry.updateDevices(devices);

    const onlineDevices = devices.filter((d) => d.state === "online");
    const connectPromises: Promise<void>[] = [];

    for (const dev of onlineDevices) {
      const sockets = await this.backend.listAppSockets(dev.id);
      for (const sock of sockets) {
        const key = `${sock.deviceId}:${sock.socketName}`;
        if (this.registry.hasSocketKey(key) || this.connectingKeys.has(key)) {
          continue;
        }
        connectPromises.push(this.connectToSocket(sock, key));
      }
    }

    await Promise.allSettled(connectPromises);
  }

  private async connectToSocket(sock: DiscoveredSocket, socketKey: string): Promise<void> {
    this.connectingKeys.add(socketKey);
    try {
      const forward = await this.backend.openForward(sock.deviceId, sock.socketName);
      const tcp = await new Promise<ReturnType<typeof createConnection>>((resolve, reject) => {
        const s = createConnection({ host: forward.host, port: forward.port });
        const onErr = (err: Error) => {
          s.off("connect", onConnect);
          reject(err);
        };
        const onConnect = () => {
          s.off("error", onErr);
          resolve(s);
        };
        s.once("error", onErr);
        s.once("connect", onConnect);
      }).catch(async (err) => {
        await forward.close();
        throw err;
      });

      const rpc = new RpcConnection(tcp, {
        heartbeat: {
          intervalMs: this.heartbeatIntervalMs,
          timeoutMs: this.heartbeatTimeoutMs,
        },
        onClose: () => {
          this.registry.unregisterApp(socketKey);
        },
      });

      const hello = await this.waitForHello(rpc, 5000).catch(async (err) => {
        rpc.close();
        await forward.close();
        throw err;
      });

      if (hello.protocol !== PROTOCOL_VERSION) {
        const reject: SessionRejectParams = {
          code: "PROTOCOL_MISMATCH",
          message: `Protocol version ${hello.protocol} is incompatible with mused protocol ${PROTOCOL_VERSION}`,
          expectedProtocol: PROTOCOL_VERSION,
        };
        rpc.sendEvent(SdkMethod.SESSION_REJECT, reject);
        rpc.close();
        await forward.close();
        return;
      }

      const welcome: SessionWelcomeParams = {
        protocol: PROTOCOL_VERSION,
        daemonVersion: this.daemonVersion,
        sessionId: `sess_${randomBytes(6).toString("hex")}`,
      };
      rpc.sendEvent(SdkMethod.SESSION_WELCOME, welcome);

      const connected: ConnectedApp = {
        socketKey,
        deviceId: sock.deviceId,
        appId: hello.app.id,
        pid: hello.app.pid,
        hello,
        connection: rpc,
        forward,
      };
      if (this.stopped) {
        rpc.close();
        await forward.close();
        return;
      }
      this.registry.registerApp(connected);
    } catch {
      // Socket may have closed before handshake completed; next scan will retry if still alive.
    } finally {
      this.connectingKeys.delete(socketKey);
    }
  }

  private waitForHello(rpc: RpcConnection, timeoutMs: number): Promise<SessionHelloParams> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off();
        reject(new Error("Timed out waiting for session.hello"));
      }, timeoutMs);

      const off = rpc.onEvent((event) => {
        if (event.method !== SdkMethod.SESSION_HELLO) return;
        clearTimeout(timer);
        off();
        if (!isSessionHelloParams(event.params)) {
          reject(new Error("Invalid session.hello payload"));
          return;
        }
        resolve(event.params);
      });
    });
  }
}
