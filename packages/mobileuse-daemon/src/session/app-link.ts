import { randomBytes } from "node:crypto";
import { addAbortListener } from "node:events";
import { createConnection } from "node:net";
import {
  type AppProtocolMismatch,
  checkSchema,
  IOS_SIMULATOR_PORT_END,
  IOS_SIMULATOR_PORT_START,
  isSessionHelloParams,
  PROTOCOL_VERSION,
  SdkMethod,
  SessionForegroundParamsSchema,
  type SessionHelloParams,
  type SessionIdentity,
  SessionIdentitySchema,
  SessionKeyboardParamsSchema,
  type SessionRejectParams,
  type SessionWelcomeParams,
} from "@mimichunterz/mobileuse-protocol";
import { type HeartbeatOptions, RpcConnection } from "@mimichunterz/mobileuse-rpc";
import type { DeviceDiscoveryBackend } from "../discovery/adb-backend.ts";
import type {
  AndroidDevice,
  DeviceWatch,
  DiscoveredSocket,
  ForwardHandle,
  IosDevice,
  TcpEndpoint,
} from "../discovery/device.ts";
import { SharedTasks } from "../discovery/shared-task.ts";
import type { SimctlBackend } from "../discovery/simctl-backend.ts";
import type { ConnectedApp, Registry } from "./registry.ts";

const SIMULATOR_HOST = "127.0.0.1";
const HELLO_TIMEOUT_MS = 5000;
const SIMULATOR_HELLO_WAIT_MS = 300;
const DORMANT_VERIFY_TIMEOUT_MS = 5000;

interface SimulatorScan {
  signal: AbortSignal;
  devices: "cached" | "refreshed";
}

type DormantProbe =
  | { kind: "waitingHello"; rpc: RpcConnection }
  | { kind: "verifying"; rpc: RpcConnection; done: Promise<SimulatorQueryError | undefined> };

type HelloWaitResult =
  | { kind: "hello"; params: unknown }
  | { kind: "timeout" }
  | { kind: "closed" };

async function awaitBounded<T>(done: Promise<T>, signal: AbortSignal): Promise<T | undefined> {
  if (signal.aborted) return undefined;
  const cancelled = Promise.withResolvers<undefined>();
  using _listener = addAbortListener(signal, () => cancelled.resolve(undefined));
  return Promise.race([done, cancelled.promise]);
}

class SimulatorQueryError extends Error {
  readonly udid: string;

  constructor(udid: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`Cannot verify app ownership on simulator ${udid}: ${detail}`, { cause });
    this.udid = udid;
  }
}

// Android scans have bounded ADB operations and keep their existing per-device lifetime.
async function waitForAndroid(
  signal: AbortSignal,
  scans: Promise<AppProtocolMismatch[]>[],
): Promise<AppProtocolMismatch[]> {
  const cancelled = Promise.withResolvers<never>();
  using _listener = addAbortListener(signal, () => cancelled.reject(signal.reason));
  return (await Promise.race([Promise.all(scans), cancelled.promise])).flat();
}

function protocolMismatch(sdkProtocol: number): SessionRejectParams {
  return {
    code: "PROTOCOL_MISMATCH",
    message: `SDK protocol ${sdkProtocol} is incompatible with mobileuse-daemon protocol ${PROTOCOL_VERSION}. If the SDK is outdated, upgrade it and rebuild and relaunch the Debug app. If mobileuse-daemon is outdated, restart it with the matching CLI.`,
    expectedProtocol: PROTOCOL_VERSION,
  };
}

export async function verifyOwner(
  hello: SessionIdentity,
  source: DiscoveredSocket | SimctlBackend,
  registry: Registry,
  signal: AbortSignal,
): Promise<string | SessionRejectParams> {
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
  const apps = await source.listRunningApps(device.id, signal);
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
  private readonly heartbeat: HeartbeatOptions;
  private readonly initialDevicesTimeoutMs: number;

  private readonly pending = new Set<RpcConnection>();
  private readonly dormantProbes = new Map<string, DormantProbe>();
  private readonly stopController = new AbortController();
  private readonly heartbeatSuspensions = new WeakMap<RpcConnection, Set<symbol>>();
  private deviceWatch: DeviceWatch | undefined;
  private watchedDevices: AndroidDevice[] = [];
  private bootedSimulators: IosDevice[] = [];
  private readonly inflightDevices = new SharedTasks<void, void>();
  private readonly inflightAndroid = new Map<string, Promise<AppProtocolMismatch[]>>();
  private readonly inflightSimulators = new SharedTasks<
    void,
    { failures: SimulatorQueryError[]; mismatches: AppProtocolMismatch[] }
  >();
  private stopped = false;

  constructor(backend: DeviceDiscoveryBackend, registry: Registry, options: AppLinkOptions) {
    this.backend = backend;
    this.simulators = options.simulators;
    this.registry = registry;
    this.daemonVersion = options.daemonVersion;
    this.heartbeat = {
      intervalMs: options.heartbeatIntervalMs ?? 5000,
      timeoutMs: options.heartbeatTimeoutMs ?? 10_000,
    };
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

  public async refreshDevices(deviceId: string | undefined, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const simulators = this.simulators;
    if (this.stopped || !simulators) return;
    if (deviceId && this.registry.getDevice(deviceId)?.platform === "android") return;
    await this.inflightDevices.run(undefined, signal, async (active) => {
      const devices = await simulators.listDevices(active);
      // An abandoned refresh must not evict input clients or overwrite a newer publication.
      active.throwIfAborted();
      simulators.input.retainDevices(devices);
      this.bootedSimulators = devices;
      this.publishDevices();
    });
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.stopController.abort();
    this.deviceWatch?.close();
    this.deviceWatch = undefined;
    for (const rpc of this.pending) rpc.close();
    const dormantVerifying: Promise<SimulatorQueryError | undefined>[] = [];
    for (const probe of [...this.dormantProbes.values()]) {
      if (probe.kind === "verifying") dormantVerifying.push(probe.done);
      probe.rpc.close();
    }
    this.dormantProbes.clear();
    this.registry.closeAll();
    await Promise.all([
      this.backend.input?.close?.(),
      this.inflightDevices.stop(),
      this.inflightSimulators.stop(),
      this.simulators?.input.close(),
      this.simulators?.stop(),
      Promise.allSettled(this.inflightAndroid.values()),
      Promise.allSettled(dormantVerifying),
    ]);
    await this.backend.drainForwards();
  }

  private syncHeartbeat({ connection, foreground }: ConnectedApp): void {
    if (connection.isClosed) return;
    // Suspended apps cannot answer pings. Transport closure still ends the session.
    const paused = this.heartbeatSuspensions.get(connection)?.size;
    connection.setHeartbeat(foreground && !paused ? this.heartbeat : undefined);
  }

  public suspendHeartbeat(app: ConnectedApp): () => void {
    const pauses = this.heartbeatSuspensions.get(app.connection) ?? new Set<symbol>();
    const token = Symbol();
    pauses.add(token);
    this.heartbeatSuspensions.set(app.connection, pauses);
    this.syncHeartbeat(app);
    return () => {
      if (pauses.delete(token) && !pauses.size) this.syncHeartbeat(app);
    };
  }

  public async scanApps(
    deviceId: string | undefined,
    signal: AbortSignal,
  ): Promise<AppProtocolMismatch[]> {
    signal.throwIfAborted();
    if (this.stopped) return [];
    if (this.simulators && deviceId && this.registry.getDevice(deviceId)?.platform === "ios") {
      // Existing sockets track disconnects and foreground changes. Every new
      // session still has to prove its UDID, PID and bundle via launchctl.
      const mismatches = await this.scanSimulatorPorts(this.simulators, deviceId, signal, "cached");
      if (!this.registry.listApps(deviceId).length) await this.refreshDevices(undefined, signal);
      return mismatches;
    }
    await this.refreshDevices(deviceId, signal);
    signal.throwIfAborted();
    if (this.stopped) return [];
    const platform = deviceId ? this.registry.getDevice(deviceId)?.platform : undefined;
    const scans: Promise<AppProtocolMismatch[]>[] = [];
    if (!deviceId || platform === "android") {
      const android: Promise<AppProtocolMismatch[]>[] = [];
      for (const dev of this.watchedDevices) {
        if (dev.state === "online" && (!deviceId || dev.id === deviceId)) {
          android.push(this.scanAndroid(dev.id));
        }
      }
      if (android.length > 0) scans.push(waitForAndroid(signal, android));
    }
    if (this.simulators && this.bootedSimulators.length && (!deviceId || platform === "ios")) {
      scans.push(this.scanSimulatorPorts(this.simulators, deviceId, signal, "refreshed"));
    }
    return (await Promise.all(scans)).flat();
  }

  private async scanSimulatorPorts(
    simulators: SimctlBackend,
    deviceId: string | undefined,
    signal: AbortSignal,
    devices: SimulatorScan["devices"],
  ): Promise<AppProtocolMismatch[]> {
    // Ports are shared across simulators. Only the caller knows which failures affect its result.
    const { failures, mismatches } = await this.inflightSimulators.run(
      undefined,
      signal,
      (active) => this.scanSimulators(simulators, { signal: active, devices }),
    );
    const failure = failures.find((error) => !deviceId || error.udid === deviceId);
    if (failure) throw failure;
    return mismatches.filter((m) => !deviceId || m.deviceId === deviceId);
  }

  private scanAndroid(deviceId: string): Promise<AppProtocolMismatch[]> {
    const current = this.inflightAndroid.get(deviceId);
    if (current) return current;
    const scan = this.connectAndroidApps(deviceId).finally(() => {
      this.inflightAndroid.delete(deviceId);
    });
    this.inflightAndroid.set(deviceId, scan);
    return scan;
  }

  private async connectAndroidApps(deviceId: string): Promise<AppProtocolMismatch[]> {
    const sockets = await this.backend.listAppSockets(deviceId);
    if (this.stopped) return [];
    const mismatches: AppProtocolMismatch[] = [];
    const connections = new Map<string, Promise<void>>();
    for (const sock of sockets) {
      const key = `${sock.deviceId}:${sock.socketName}`;
      if (this.registry.hasSocketKey(key) || connections.has(key)) continue;
      const pending = this.backend
        .openForward(sock.deviceId, sock.socketName)
        .then((forward) => this.connect(key, sock, forward, mismatches))
        .catch(() => {
          // A device can disappear during discovery.
        });
      connections.set(key, pending);
    }
    await Promise.all(connections.values());
    return mismatches;
  }

  private async scanSimulators(simulators: SimctlBackend, scan: SimulatorScan) {
    const mismatches: AppProtocolMismatch[] = [];
    const connections: Promise<void>[] = [];
    for (let port = IOS_SIMULATOR_PORT_START; port <= IOS_SIMULATOR_PORT_END; port++) {
      const key = `${SIMULATOR_HOST}:${port}`;
      if (this.registry.hasSocketKey(key)) continue;
      const dormant = this.dormantProbes.get(key);
      if (dormant) {
        if (dormant.kind === "verifying") {
          connections.push(
            awaitBounded(dormant.done, scan.signal).then((error) => {
              if (error) throw error;
            }),
          );
        }
        continue;
      }
      connections.push(
        this.connect(key, simulators, { host: SIMULATOR_HOST, port }, mismatches, scan),
      );
    }
    // Closed ports and invalid handshakes are expected. Keep successful sessions even if a
    // different port required a simulator query that failed.
    const results = await Promise.allSettled(connections);
    const failures = results.flatMap((result) =>
      result.status === "rejected" && result.reason instanceof SimulatorQueryError
        ? [result.reason]
        : [],
    );
    return { failures, mismatches };
  }

  private async connect(
    socketKey: string,
    source: DiscoveredSocket | SimctlBackend,
    endpoint: TcpEndpoint | ForwardHandle,
    mismatches: AppProtocolMismatch[],
    scan?: SimulatorScan,
  ): Promise<void> {
    const forward = "close" in endpoint ? endpoint : undefined;
    let rpc: RpcConnection | undefined;
    let registered = false;
    let parked = false;
    try {
      if (this.stopped || scan?.signal.aborted) return;
      const socket =
        endpoint.path !== undefined
          ? createConnection(endpoint.path)
          : createConnection({ host: endpoint.host, port: endpoint.port });
      rpc = new RpcConnection(socket);
      this.pending.add(rpc);
      // The handshake belongs to both this probe and this socket. Registered and parked sessions outlive it.
      const active = scan ? AbortSignal.any([scan.signal, rpc.closedSignal]) : rpc.closedSignal;
      using _close = addAbortListener(active, () => rpc?.close());
      const waitResult = await this.waitForHello(
        rpc,
        scan ? SIMULATOR_HELLO_WAIT_MS : HELLO_TIMEOUT_MS,
      );
      if (this.stopped || active.aborted || rpc.isClosed) return;
      if (waitResult.kind === "closed") return;
      if (waitResult.kind === "timeout") {
        if (scan && source === this.simulators) {
          this.parkDormantProbe(socketKey, source, rpc);
          parked = true;
        }
        return;
      }
      const hello = waitResult.params;
      if (!checkSchema(SessionIdentitySchema, hello)) return;
      if (hello.protocol !== PROTOCOL_VERSION) {
        const rejection = protocolMismatch(hello.protocol);
        rpc.sendEvent(SdkMethod.SESSION_REJECT, rejection);
        // An SDK may disconnect immediately after rejection. Verification belongs to the scan.
        // A concurrent caller for a newly booted device can join a cached scan.
        const owner = await this.resolveHello(
          hello,
          source,
          scan?.signal ?? active,
          scan?.devices === "cached",
        );
        if (typeof owner === "string") {
          mismatches.push({
            deviceId: owner,
            appId: hello.app.id,
            pid: hello.app.pid,
            sdkProtocol: hello.protocol,
            mobileuseDaemonProtocol: PROTOCOL_VERSION,
            message: rejection.message,
          });
        }
        return;
      }
      if (!isSessionHelloParams(hello)) return;
      const deviceId = await this.resolveHello(hello, source, active, true);
      if (this.stopped || active.aborted) return;
      if (typeof deviceId !== "string") {
        rpc.sendEvent(SdkMethod.SESSION_REJECT, deviceId);
        return;
      }
      registered = this.registerApp(socketKey, deviceId, hello, rpc, forward);
    } finally {
      if (rpc) this.pending.delete(rpc);
      if (!registered && !parked) {
        rpc?.close();
        await forward?.close();
      }
    }
  }

  private registerApp(
    socketKey: string,
    deviceId: string,
    hello: SessionHelloParams,
    rpc: RpcConnection,
    forward?: ForwardHandle,
  ): boolean {
    const welcome: SessionWelcomeParams = {
      protocol: PROTOCOL_VERSION,
      daemonVersion: this.daemonVersion,
      sessionId: `sess_${randomBytes(6).toString("hex")}`,
    };
    rpc.sendEvent(SdkMethod.SESSION_WELCOME, welcome);
    if (rpc.isClosed) return false;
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
    this.syncHeartbeat(app);
    rpc.onEvent(({ method, params }) => {
      if (method === SdkMethod.SESSION_FOREGROUND) {
        if (!checkSchema(SessionForegroundParamsSchema, params)) {
          app.connection.close();
          return;
        }
        if (app.foreground === params.foreground) return;
        app.foreground = params.foreground;
        if (!app.foreground) delete app.keyboard;
        this.syncHeartbeat(app);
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
    rpc.closedSignal.addEventListener(
      "abort",
      () => {
        this.registry.unregisterApp(socketKey);
      },
      { once: true },
    );
    return true;
  }

  private deleteDormantProbe(socketKey: string, rpc: RpcConnection): void {
    if (this.dormantProbes.get(socketKey)?.rpc === rpc) {
      this.dormantProbes.delete(socketKey);
    }
  }

  private parkDormantProbe(socketKey: string, simulators: SimctlBackend, rpc: RpcConnection): void {
    this.dormantProbes.set(socketKey, { kind: "waitingHello", rpc });

    const onClose = () => {
      offHello();
      this.deleteDormantProbe(socketKey, rpc);
    };
    rpc.closedSignal.addEventListener("abort", onClose, { once: true });

    const offHello = rpc.onEvent((event) => {
      if (event.method !== SdkMethod.SESSION_HELLO) return;
      offHello();
      rpc.closedSignal.removeEventListener("abort", onClose);
      if (this.stopped || rpc.isClosed) {
        this.deleteDormantProbe(socketKey, rpc);
        return;
      }
      // Schedule verification asynchronously so dormantProbes enters "verifying" before finally can run.
      const done = Promise.resolve().then(() =>
        this.completeDormantHello(socketKey, simulators, rpc, event.params),
      );
      this.dormantProbes.set(socketKey, { kind: "verifying", rpc, done });
    });
  }

  private async completeDormantHello(
    socketKey: string,
    simulators: SimctlBackend,
    rpc: RpcConnection,
    rawHello: unknown,
  ): Promise<SimulatorQueryError | undefined> {
    let registered = false;
    const active = AbortSignal.any([
      this.stopController.signal,
      rpc.closedSignal,
      AbortSignal.timeout(DORMANT_VERIFY_TIMEOUT_MS),
    ]);
    try {
      if (this.stopped || active.aborted) return undefined;
      if (!checkSchema(SessionIdentitySchema, rawHello)) return undefined;
      if (rawHello.protocol !== PROTOCOL_VERSION) {
        rpc.sendEvent(SdkMethod.SESSION_REJECT, protocolMismatch(rawHello.protocol));
        return undefined;
      }
      if (!isSessionHelloParams(rawHello)) return undefined;
      const deviceId = await this.resolveHello(rawHello, simulators, active, true);
      if (this.stopped || active.aborted) return undefined;
      if (typeof deviceId !== "string") {
        rpc.sendEvent(SdkMethod.SESSION_REJECT, deviceId);
        return undefined;
      }
      registered = this.registerApp(socketKey, deviceId, rawHello, rpc);
      return undefined;
    } catch (error) {
      // Return SimulatorQueryError to any concurrent scanApps waiter without rejecting in background.
      return error instanceof SimulatorQueryError ? error : undefined;
    } finally {
      this.deleteDormantProbe(socketKey, rpc);
      if (!registered) rpc.close();
    }
  }

  private async resolveHello(
    hello: SessionIdentity,
    source: DiscoveredSocket | SimctlBackend,
    signal: AbortSignal,
    refreshUnknown: boolean,
  ): Promise<string | SessionRejectParams> {
    const udid = hello.device.simulatorUdid;
    if (source !== this.simulators || hello.sdk.platform !== "ios" || !udid) {
      return verifyOwner(hello, source, this.registry, signal);
    }
    try {
      if (refreshUnknown && !this.registry.getDevice(udid)) {
        await this.refreshDevices(undefined, signal);
      }
      signal.throwIfAborted();
      return await verifyOwner(hello, source, this.registry, signal);
    } catch (cause) {
      signal.throwIfAborted();
      throw new SimulatorQueryError(udid, cause);
    }
  }

  private async waitForHello(rpc: RpcConnection, timeoutMs: number): Promise<HelloWaitResult> {
    if (rpc.isClosed) return { kind: "closed" };
    const hello = Promise.withResolvers<HelloWaitResult>();
    const off = rpc.onEvent((event) => {
      if (event.method === SdkMethod.SESSION_HELLO) {
        hello.resolve({ kind: "hello", params: event.params });
      }
    });
    using _closed = addAbortListener(rpc.closedSignal, () => hello.resolve({ kind: "closed" }));
    const timer = setTimeout(() => hello.resolve({ kind: "timeout" }), timeoutMs);
    try {
      return await hello.promise;
    } finally {
      clearTimeout(timer);
      off();
    }
  }
}
