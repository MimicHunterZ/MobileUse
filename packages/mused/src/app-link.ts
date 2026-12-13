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
import type {
  DeviceDiscoveryBackend,
  DeviceWatch,
  DiscoveredDevice,
  DiscoveredSocket,
} from "./adb-backend.ts";
import type { ConnectedApp, Registry } from "./registry.ts";
import type { SimctlBackend } from "./simctl-backend.ts";

export interface AppLinkOptions {
  daemonVersion: string;
  simulators?: SimctlBackend;
  heartbeatIntervalMs?: number;
  heartbeatTimeoutMs?: number;
  /** How long `start()` waits for the first device list before serving anyway. */
  initialDevicesTimeoutMs?: number;
}

export class AppLink {
  private readonly backend: DeviceDiscoveryBackend;
  private readonly simulators?: SimctlBackend;
  private readonly registry: Registry;
  private readonly daemonVersion: string;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly initialDevicesTimeoutMs: number;

  private readonly connectingKeys = new Set<string>();
  private deviceWatch?: DeviceWatch;
  private watchedDevices: DiscoveredDevice[] = [];
  private bootedSimulators: DiscoveredDevice[] = [];
  private inflightDevices?: Promise<void>;
  private inflightScan?: Promise<void>;
  private stopped = false;

  constructor(backend: DeviceDiscoveryBackend, registry: Registry, options: AppLinkOptions) {
    this.backend = backend;
    this.simulators = options.simulators;
    this.registry = registry;
    this.daemonVersion = options.daemonVersion;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? 5000;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs ?? 10_000;
    this.initialDevicesTimeoutMs = options.initialDevicesTimeoutMs ?? 3000;
  }

  public async start(): Promise<void> {
    await this.backend.cleanupStaleForwards();
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, this.initialDevicesTimeoutMs);
      this.deviceWatch = this.backend.watchDevices((devices) => {
        if (this.stopped) return;
        this.watchedDevices = devices;
        this.publishDevices();
        clearTimeout(timer);
        resolve();
      });
    });
  }

  private publishDevices(): void {
    this.registry.updateDevices([...this.watchedDevices, ...this.bootedSimulators]);
  }

  public refreshDevices(): Promise<void> {
    if (this.stopped || !this.simulators) return Promise.resolve();
    this.inflightDevices ??= this.simulators
      .listDevices()
      .then((devices) => {
        if (this.stopped) return;
        this.bootedSimulators = devices;
        this.publishDevices();
      })
      .finally(() => {
        this.inflightDevices = undefined;
      });
    return this.inflightDevices;
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.deviceWatch?.close();
    this.deviceWatch = undefined;
    this.registry.closeAll();
    await this.backend.cleanupStaleForwards();
  }

  /**
   * Scans online devices for MobileUse sockets and connects to new ones. Concurrent callers share
   * one in-flight scan so slow adb calls never pile up.
   */
  public scanApps(): Promise<void> {
    if (this.stopped) return Promise.resolve();
    this.inflightScan ??= this.scan().finally(() => {
      this.inflightScan = undefined;
    });
    return this.inflightScan;
  }

  private async scan(): Promise<void> {
    await this.refreshDevices();
    if (this.stopped) return;
    const connectPromises: Promise<void>[] = [];

    for (const dev of this.watchedDevices) {
      if (dev.state !== "online") continue;
      const sockets = await this.backend.listAppSockets(dev.id);
      if (this.stopped) return;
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
      // Socket may have closed before handshake completed; the next on-demand scan retries.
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
