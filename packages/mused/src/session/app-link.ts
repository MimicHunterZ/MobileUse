import { randomBytes } from "node:crypto";
import { addAbortListener } from "node:events";
import { createConnection, type Socket } from "node:net";
import {
  checkSchema,
  IOS_SIMULATOR_PORT_END,
  IOS_SIMULATOR_PORT_START,
  isSessionHelloParams,
  PROTOCOL_VERSION,
  SdkMethod,
  SessionForegroundParamsSchema,
  type SessionHelloParams,
  SessionKeyboardParamsSchema,
  type SessionRejectParams,
  type SessionWelcomeParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import type { DeviceDiscoveryBackend } from "../discovery/adb-backend.ts";
import type {
  AndroidDevice,
  DeviceWatch,
  DiscoveredSocket,
  ForwardHandle,
  IosDevice,
  TcpEndpoint,
} from "../discovery/device.ts";
import type { SimctlBackend } from "../discovery/simctl-backend.ts";
import type { ConnectedApp, Registry } from "./registry.ts";

const SIMULATOR_HOST = "127.0.0.1";
const HELLO_TIMEOUT_MS = 5000;

class SimulatorQueryError extends Error {
  readonly udid: string;

  constructor(udid: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Cannot verify app ownership on simulator ${udid}: ${detail}`, { cause });
    this.udid = udid;
  }
}

// A cancelled command must leave the scan running for other callers.
async function waitForDiscovery(signal: AbortSignal, scan: () => Promise<void>): Promise<void> {
  signal.throwIfAborted();
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => reject(signal.reason);
  });
  using _listener = addAbortListener(signal, cancel);
  await Promise.race([scan(), cancelled]);
}

export async function resolveSession(
  hello: SessionHelloParams,
  source: DiscoveredSocket | SimctlBackend,
  registry: Registry,
): Promise<string | SessionRejectParams> {
  if (hello.protocol !== PROTOCOL_VERSION) {
    return {
      code: "PROTOCOL_MISMATCH",
      message: `Protocol version ${hello.protocol} is incompatible with mused protocol ${PROTOCOL_VERSION}`,
      expectedProtocol: PROTOCOL_VERSION,
    };
  }
  if ("deviceId" in source) {
    if (hello.sdk.platform !== "android" || hello.app.pid !== source.pid) {
      return { code: "INVALID_ARGS", message: "SDK does not match the forwarded Android socket" };
    }
    return source.deviceId;
  }

  const udid = hello.device.simulatorUdid;
  const device = udid && registry.getDevice(udid);
  if (
    hello.sdk.platform !== "ios" ||
    !device ||
    device.platform !== "ios" ||
    device.state !== "online"
  ) {
    return { code: "NOT_FOUND", message: "SDK does not match a booted iOS simulator" };
  }
  const apps = await source.listRunningApps(device.id);
  if (apps.get(hello.app.pid) !== hello.app.id || !registry.getDevice(device.id)) {
    return { code: "NOT_FOUND", message: "SDK does not match a running simulator app" };
  }
  return device.id;
}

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
  private readonly simulators: SimctlBackend | undefined;
  private readonly registry: Registry;
  private readonly daemonVersion: string;
  private readonly heartbeatIntervalMs: number;
  private readonly heartbeatTimeoutMs: number;
  private readonly initialDevicesTimeoutMs: number;

  private readonly pending = new Set<RpcConnection>();
  private readonly heartbeatSuspensions = new Map<RpcConnection, number>();
  private deviceWatch: DeviceWatch | undefined;
  private watchedDevices: AndroidDevice[] = [];
  private bootedSimulators: IosDevice[] = [];
  private inflightDevices: Promise<void> | undefined;
  private readonly inflightAndroid = new Map<string, Promise<void>>();
  private inflightSimulators: Promise<SimulatorQueryError[]> | undefined;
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

  public refreshDevices(deviceId?: string): Promise<void> {
    if (this.stopped || !this.simulators) return Promise.resolve();
    if (deviceId && this.registry.getDevice(deviceId)?.platform === "android")
      return Promise.resolve();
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
    this.simulators?.input.retainDevices([]);
    this.deviceWatch?.close();
    this.deviceWatch = undefined;
    for (const rpc of this.pending) rpc.close();
    this.registry.closeAll();
    await Promise.allSettled(this.inflightAndroid.values());
    await this.backend.drainForwards();
  }

  public scanApps(deviceId: string | undefined, signal: AbortSignal): Promise<void> {
    return waitForDiscovery(signal, () => this.discoverApps(deviceId));
  }

  public scanInputApps(deviceId: string, signal: AbortSignal): Promise<void> {
    return waitForDiscovery(signal, () => this.discoverInputApps(deviceId));
  }

  public suspendHeartbeat(app: ConnectedApp): () => void {
    const rpc = app.connection;
    const next = (this.heartbeatSuspensions.get(rpc) ?? 0) + 1;
    this.heartbeatSuspensions.set(rpc, next);
    rpc.setHeartbeat(undefined);
    let active = true;
    return () => {
      if (!active) return;
      active = false;
      const remaining = (this.heartbeatSuspensions.get(rpc) ?? 1) - 1;
      if (remaining > 0) {
        this.heartbeatSuspensions.set(rpc, remaining);
        return;
      }
      this.heartbeatSuspensions.delete(rpc);
      if (!rpc.isClosed) {
        rpc.setHeartbeat(
          app.foreground
            ? { intervalMs: this.heartbeatIntervalMs, timeoutMs: this.heartbeatTimeoutMs }
            : undefined,
        );
      }
    };
  }

  private async discoverApps(deviceId: string | undefined): Promise<void> {
    await this.refreshDevices(deviceId);
    if (this.stopped) return;
    const platform = deviceId ? this.registry.getDevice(deviceId)?.platform : undefined;
    const scans: Promise<void>[] = [];
    if (!deviceId || platform === "android") {
      for (const dev of this.watchedDevices) {
        if (dev.state === "online" && (!deviceId || dev.id === deviceId)) {
          scans.push(this.scanAndroid(dev.id));
        }
      }
    }
    if (this.simulators && this.bootedSimulators.length && (!deviceId || platform === "ios")) {
      scans.push(this.scanSimulatorPorts(this.simulators, deviceId));
    }
    await Promise.all(scans);
  }

  private async discoverInputApps(deviceId: string): Promise<void> {
    if (this.stopped) return;
    if (!this.simulators || this.registry.getDevice(deviceId)?.platform !== "ios") {
      return this.discoverApps(deviceId);
    }
    // The HID backend checks the locked simulator's boot state before sending.
    await this.scanSimulatorPorts(this.simulators, deviceId);
    if (!this.registry.listApps(deviceId).length) await this.refreshDevices();
  }

  private async scanSimulatorPorts(simulators: SimctlBackend, deviceId?: string): Promise<void> {
    this.inflightSimulators ??= this.scanSimulators(simulators).finally(() => {
      this.inflightSimulators = undefined;
    });
    // Ports are shared across simulators. Only the caller knows which failures affect its result.
    const failures = await this.inflightSimulators;
    const failure = failures.find((error) => !deviceId || error.udid === deviceId);
    if (failure) throw failure;
  }

  private scanAndroid(deviceId: string): Promise<void> {
    const current = this.inflightAndroid.get(deviceId);
    if (current) return current;
    const scan = this.connectAndroidApps(deviceId).finally(() => {
      this.inflightAndroid.delete(deviceId);
    });
    this.inflightAndroid.set(deviceId, scan);
    return scan;
  }

  private async connectAndroidApps(deviceId: string): Promise<void> {
    const sockets = await this.backend.listAppSockets(deviceId);
    if (this.stopped) return;
    const connections = new Map<string, Promise<void>>();
    for (const sock of sockets) {
      const key = `${sock.deviceId}:${sock.socketName}`;
      if (this.registry.hasSocketKey(key) || connections.has(key)) continue;
      const pending = this.backend
        .openForward(sock.deviceId, sock.socketName)
        .then((forward) => this.connect(key, sock, forward))
        .catch(() => {
          // A device can disappear during discovery.
        });
      connections.set(key, pending);
    }
    await Promise.all(connections.values());
  }

  private async scanSimulators(simulators: SimctlBackend): Promise<SimulatorQueryError[]> {
    const connections: Promise<void>[] = [];
    for (let port = IOS_SIMULATOR_PORT_START; port <= IOS_SIMULATOR_PORT_END; port++) {
      const key = `${SIMULATOR_HOST}:${port}`;
      if (this.registry.hasSocketKey(key)) continue;
      connections.push(this.connect(key, simulators, { host: SIMULATOR_HOST, port }));
    }
    // Closed ports and invalid handshakes are expected. Keep successful sessions even if a
    // different port required a simulator query that failed.
    const results = await Promise.allSettled(connections);
    return results.flatMap((result) =>
      result.status === "rejected" && result.reason instanceof SimulatorQueryError
        ? [result.reason]
        : [],
    );
  }

  private async connect(
    socketKey: string,
    source: DiscoveredSocket | SimctlBackend,
    endpoint: TcpEndpoint | ForwardHandle,
  ): Promise<void> {
    const forward = "close" in endpoint ? endpoint : undefined;
    let rpc: RpcConnection | undefined;
    let registered = false;
    try {
      if (this.stopped) return;
      const socket =
        endpoint.path !== undefined
          ? createConnection(endpoint.path)
          : createConnection({ host: endpoint.host, port: endpoint.port });
      const heartbeat = {
        intervalMs: this.heartbeatIntervalMs,
        timeoutMs: this.heartbeatTimeoutMs,
      };
      rpc = new RpcConnection(socket, {
        heartbeat,
        onClose: () => {
          if (rpc) this.heartbeatSuspensions.delete(rpc);
          if (registered) this.registry.unregisterApp(socketKey);
        },
      });
      this.pending.add(rpc);
      const hello = await this.waitForHello(rpc, socket, HELLO_TIMEOUT_MS);
      const deviceId = await this.resolveHello(hello, source);
      if (this.stopped || rpc.isClosed) return;
      if (typeof deviceId !== "string") {
        rpc.sendEvent(SdkMethod.SESSION_REJECT, deviceId);
        return;
      }
      const welcome: SessionWelcomeParams = {
        protocol: PROTOCOL_VERSION,
        daemonVersion: this.daemonVersion,
        sessionId: `sess_${randomBytes(6).toString("hex")}`,
      };
      rpc.sendEvent(SdkMethod.SESSION_WELCOME, welcome);
      const app: ConnectedApp = {
        socketKey,
        deviceId,
        appId: hello.app.id,
        pid: hello.app.pid,
        hello,
        foreground: hello.foreground,
        connection: rpc,
        ...(forward && { forward }),
      };
      if (!app.foreground) rpc.setHeartbeat(undefined);
      rpc.onEvent(({ method, params }) => {
        if (method === SdkMethod.SESSION_FOREGROUND) {
          if (!checkSchema(SessionForegroundParamsSchema, params)) {
            app.connection.close();
            return;
          }
          if (app.foreground === params.foreground) return;
          app.foreground = params.foreground;
          if (!app.foreground) delete app.keyboard;
          // Suspended apps cannot answer pings. Transport closure still ends the session.
          const paused = (this.heartbeatSuspensions.get(app.connection) ?? 0) > 0;
          app.connection.setHeartbeat(!paused && app.foreground ? heartbeat : undefined);
          return;
        }
        if (method !== SdkMethod.SESSION_KEYBOARD) return;
        if (!checkSchema(SessionKeyboardParamsSchema, params)) {
          app.connection.close();
          return;
        }
        if (app.foreground) app.keyboard = params;
      });
      this.registry.registerApp(app);
      registered = true;
    } finally {
      if (rpc) this.pending.delete(rpc);
      if (!registered) {
        rpc?.close();
        await forward?.close();
      }
    }
  }

  private async resolveHello(
    hello: SessionHelloParams,
    source: DiscoveredSocket | SimctlBackend,
  ): Promise<string | SessionRejectParams> {
    const udid = hello.device.simulatorUdid;
    if (
      source !== this.simulators ||
      hello.protocol !== PROTOCOL_VERSION ||
      hello.sdk.platform !== "ios" ||
      !udid
    ) {
      return resolveSession(hello, source, this.registry);
    }
    try {
      if (!this.registry.getDevice(udid)) await this.refreshDevices();
      return await resolveSession(hello, source, this.registry);
    } catch (cause) {
      throw new SimulatorQueryError(udid, cause);
    }
  }

  private waitForHello(
    rpc: RpcConnection,
    socket: Socket,
    timeoutMs: number,
  ): Promise<SessionHelloParams> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        socket.off("close", onClose);
        off();
      };
      const onClose = () => {
        cleanup();
        reject(new Error("Connection closed before session.hello"));
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error("Timed out waiting for session.hello"));
      }, timeoutMs);
      socket.once("close", onClose);
      const off = rpc.onEvent((event) => {
        if (event.method !== SdkMethod.SESSION_HELLO) return;
        cleanup();
        if (!isSessionHelloParams(event.params)) {
          reject(new Error("Invalid session.hello payload"));
          return;
        }
        resolve(event.params);
      });
    });
  }
}
