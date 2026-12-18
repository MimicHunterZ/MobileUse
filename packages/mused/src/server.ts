import { appendFileSync, chmodSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import {
  type AppsListParams,
  AppsListParamsSchema,
  type AppsListResult,
  type CliHelloParams,
  CliHelloParamsSchema,
  type CliHelloResult,
  DaemonMethod,
  type DaemonStatusResult,
  type DaemonStopResult,
  DEFAULT_TREE_FORMAT,
  type DevicesListResult,
  EmptyParamsSchema,
  type FindParams,
  FindParamsSchema,
  type FindResult,
  type InputParams,
  InputParamsSchema,
  type InputResult,
  type JsonValue,
  type LockAcquireParams,
  LockAcquireParamsSchema,
  type LockListResult,
  type LockReleaseParams,
  LockReleaseParamsSchema,
  type LockReleaseResult,
  type LockView,
  PROTOCOL_VERSION,
  type RpcRequest,
  SdkMethod,
  SdkModule,
  type TreeGetJsonResult,
  type TreeGetParams,
  TreeGetParamsSchema,
  type TreeGetTextResult,
  type TreeGetYamlResult,
  validateSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { AdbBackend, type DeviceDiscoveryBackend } from "./adb-backend.ts";
import { AppLink } from "./app-link.ts";
import { MUSED_VERSION } from "./client.ts";
import { parseDurationMs } from "./duration.ts";
import { findNodes } from "./find.ts";
import { InputRouter } from "./input-router.ts";
import { LockManager } from "./lock-manager.ts";
import { ensureMuseHome, type MusePaths, resolveMusePaths } from "./paths.ts";
import { type ConnectedApp, Registry, requireForeground } from "./registry.ts";
import { SimctlBackend } from "./simctl-backend.ts";
import { SnapshotResolver } from "./snapshot-resolver.ts";
import {
  serializeTreeJson,
  serializeTreeText,
  serializeTreeYaml,
  type TreeSnapshot,
} from "./tree-service.ts";

const daemonMethods = Object.values(DaemonMethod);
const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;
/** Leaves room for the SDK's TIMEOUT error to reach the CLI before the CLI's own deadline fires. */
const SDK_TIMEOUT_MARGIN_MS = 200;

function parseParams<T>(
  schema: Parameters<typeof validateSchema>[0],
  params: unknown,
  method: string,
): T {
  const checked = validateSchema<T>(schema, params ?? {});
  if (!checked.ok) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Invalid params for ${method}: ${checked.errors.join("; ")}`,
      method === DaemonMethod.INPUT ? { delivery: "not_sent" } : undefined,
    );
  }
  return checked.value;
}

/** Resolves true when another process is already accepting connections on the socket. */
function isSocketAlive(socketPath: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection(socketPath);
    probe.once("connect", () => {
      probe.destroy();
      resolve(true);
    });
    probe.once("error", () => resolve(false));
  });
}

export interface MusedServerOptions {
  paths?: MusePaths;
  backend?: DeviceDiscoveryBackend;
  onStopRequested?: () => void;
}

export class MusedServer {
  public readonly paths: MusePaths;
  public readonly registry: Registry;
  public readonly locks: LockManager;
  public readonly appLink: AppLink;

  private readonly input: InputRouter;
  private readonly onStopRequested?: () => void;
  private server?: Server;
  private readonly cliConnections = new Set<RpcConnection>();
  private startedAt = 0;

  constructor(options: MusedServerOptions = {}) {
    this.paths = options.paths ?? resolveMusePaths();
    this.registry = new Registry(this.paths.artifactsDir);
    this.locks = new LockManager();
    const backend = options.backend ?? new AdbBackend();
    const simulators =
      !options.backend && process.platform === "darwin" ? new SimctlBackend() : undefined;
    this.appLink = new AppLink(backend, this.registry, {
      daemonVersion: MUSED_VERSION,
      simulators,
    });
    this.input = new InputRouter(
      this.locks,
      this.registry,
      this.appLink,
      new SnapshotResolver(this.registry),
      backend.input,
      simulators?.input,
    );
    this.onStopRequested = options.onStopRequested;
  }

  public async start(): Promise<void> {
    ensureMuseHome(this.paths);
    if (existsSync(this.paths.socketPath)) {
      if (await isSocketAlive(this.paths.socketPath)) {
        throw new Error(`Another mused is already listening on ${this.paths.socketPath}`);
      }
      try {
        unlinkSync(this.paths.socketPath);
      } catch {
        // Ignore
      }
    }

    this.startedAt = Date.now();
    await this.appLink.start();

    await new Promise<void>((resolve, reject) => {
      const srv = createServer((socket) => this.handleCliSocket(socket));
      srv.once("error", reject);
      srv.listen(this.paths.socketPath, () => {
        srv.off("error", reject);
        try {
          chmodSync(this.paths.socketPath, 0o600);
        } catch {
          // Ignore on non-POSIX filesystems
        }
        this.server = srv;
        resolve();
      });
    });

    try {
      writeFileSync(this.paths.pidPath, `${process.pid}\n`, { mode: 0o600 });
    } catch {
      // Ignore PID file failure
    }
  }

  public async stop(): Promise<void> {
    for (const conn of [...this.cliConnections]) {
      conn.close();
    }
    this.cliConnections.clear();

    if (this.server) {
      const srv = this.server;
      this.server = undefined;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    await this.appLink.stop();

    for (const p of [this.paths.socketPath, this.paths.pidPath]) {
      if (existsSync(p)) {
        try {
          unlinkSync(p);
        } catch {
          // Ignore
        }
      }
    }
  }

  private handleCliSocket(socket: Socket): void {
    const conn = new RpcConnection(socket, {
      onClose: () => {
        this.cliConnections.delete(conn);
      },
    });
    this.cliConnections.add(conn);

    conn.onRequest((req, signal) => this.handleCliRequest(req, signal));
  }

  private async handleCliRequest(req: RpcRequest, signal: AbortSignal): Promise<JsonValue> {
    return (await this.dispatchCliRequest(req, signal)) as unknown as JsonValue;
  }

  private async dispatchCliRequest(
    req: RpcRequest,
    signal: AbortSignal,
  ): Promise<
    | CliHelloResult
    | DaemonStatusResult
    | DaemonStopResult
    | DevicesListResult
    | AppsListResult
    | LockView
    | LockReleaseResult
    | LockListResult
    | TreeGetTextResult
    | TreeGetYamlResult
    | TreeGetJsonResult
    | InputResult
    | FindResult
  > {
    const method = daemonMethods.find((name) => name === req.method);
    const noParams = () => parseParams(EmptyParamsSchema, req.params, req.method);

    switch (method) {
      case DaemonMethod.CLI_HELLO: {
        const params = parseParams<CliHelloParams>(CliHelloParamsSchema, req.params, method);
        if (params.protocol !== PROTOCOL_VERSION) {
          throw new RpcProtocolError(
            "PROTOCOL_MISMATCH",
            `CLI protocol ${params.protocol} is incompatible with mused protocol ${PROTOCOL_VERSION}`,
            { expectedProtocol: PROTOCOL_VERSION },
          );
        }
        return { protocol: PROTOCOL_VERSION, daemonVersion: MUSED_VERSION };
      }

      case DaemonMethod.DAEMON_STATUS:
        noParams();
        await this.appLink.refreshDevices();
        return {
          running: true,
          version: MUSED_VERSION,
          protocol: PROTOCOL_VERSION,
          pid: process.pid,
          uptimeMs: Date.now() - this.startedAt,
          devices: this.registry.listDevices().length,
          apps: this.registry.listApps().length,
          locks: this.locks.list().length,
        };

      case DaemonMethod.DAEMON_STOP:
        noParams();
        // Reply first, then schedule graceful shutdown on next tick
        setImmediate(() => {
          void this.stop().finally(() => {
            this.onStopRequested?.();
          });
        });
        return { stopping: true };

      case DaemonMethod.DEVICES_LIST: {
        noParams();
        await this.appLink.refreshDevices();
        const devices = this.registry.listDevices().map((d) => ({
          id: d.id,
          platform: d.platform,
          model: d.model,
          osVersion: d.osVersion,
          state: d.state,
          lock: this.locks.getLockForDevice(d.id),
        }));
        return { devices };
      }

      case DaemonMethod.APPS_LIST: {
        const params = parseParams<AppsListParams>(AppsListParamsSchema, req.params, method);
        await this.appLink.scanApps(params.device);
        return { apps: this.registry.listApps(params.device) };
      }

      case DaemonMethod.LOCK_ACQUIRE: {
        const params = parseParams<LockAcquireParams>(LockAcquireParamsSchema, req.params, method);
        await this.appLink.scanApps(params.device);
        const dev = this.registry.resolveSingleDevice(params.device);
        const ttlMs = params.ttl !== undefined ? parseDurationMs(params.ttl, "ttl") : undefined;
        return this.locks.acquire(dev.id, { ttlMs, note: params.note });
      }

      case DaemonMethod.LOCK_RELEASE: {
        const params = parseParams<LockReleaseParams>(LockReleaseParamsSchema, req.params, method);
        const force = params.force === true;
        let deviceId = params.device;
        if (force && !deviceId) {
          await this.appLink.refreshDevices();
          deviceId = this.registry.resolveSingleDevice().id;
        }
        return this.locks.release({ lockId: params.lock, deviceId, force });
      }

      case DaemonMethod.LOCK_LIST:
        noParams();
        return { locks: this.locks.list() };

      case DaemonMethod.TREE_GET: {
        const params = parseParams<TreeGetParams>(TreeGetParamsSchema, req.params, method);
        const timeoutMs = req.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
        return this.handleTreeGet(params, timeoutMs, signal);
      }

      case DaemonMethod.INPUT: {
        const params = parseParams<InputParams>(InputParamsSchema, req.params, method);
        try {
          return await this.input.run(params, req.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS, signal);
        } catch (error) {
          // The RPC layer discards replies once the caller has cancelled or disconnected.
          if (
            signal.aborted &&
            error instanceof RpcProtocolError &&
            error.data?.release === "unknown"
          ) {
            appendFileSync(
              join(this.paths.homeDir, "input-errors.log"),
              `${new Date().toISOString()} ${params.action} ${error.code} delivery=unknown release=unknown\n`,
              { mode: 0o600 },
            );
          }
          throw error;
        }
      }

      case DaemonMethod.FIND: {
        const params = parseParams<FindParams>(FindParamsSchema, req.params, method);
        const timeoutMs = req.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
        return this.handleFind(params, timeoutMs, signal);
      }

      case undefined:
        throw new RpcProtocolError("UNSUPPORTED", `Unknown mused method: ${req.method}`);
    }
  }

  /** Validates & renews the lock, then runs `fn` on the device queue with the resolved app. */
  private withApp<T>(
    params: { lock?: string; device?: string; app?: string },
    signal: AbortSignal,
    fn: (app: ConnectedApp) => Promise<T>,
  ): Promise<T> {
    return this.locks.enqueueLocked(params, signal, async (deviceId, checkActive) => {
      let app: ConnectedApp;
      try {
        app = this.registry.resolveApp(deviceId, params.app);
      } catch (err) {
        if (err instanceof RpcProtocolError && err.code === "NOT_FOUND") {
          await this.appLink.scanApps(deviceId);
          checkActive();
          app = this.registry.resolveApp(deviceId, params.app);
        } else {
          throw err;
        }
      }
      const uiModule = app.hello.modules.find((m) => m.name === SdkModule.UI.NAME);
      if (!uiModule?.methods.includes(SdkModule.UI.GET_TREE)) {
        throw new RpcProtocolError(
          "UNSUPPORTED",
          `App ${app.appId} does not declare ${SdkMethod.UI_GET_TREE} capability`,
        );
      }
      return fn(app);
    });
  }

  private capture(
    app: ConnectedApp,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<TreeSnapshot> {
    requireForeground(app);
    return this.registry.snapshotStore(app).refresh(app.connection, signal, (requestId, onSent) =>
      app.connection.request(
        SdkMethod.UI_GET_TREE,
        { includeHidden: true },
        {
          requestId: app.hello.sdk.platform === "android" ? requestId : undefined,
          timeoutMs: Math.max(1, timeoutMs - SDK_TIMEOUT_MARGIN_MS),
          signal,
          onSent,
        },
      ),
    );
  }

  private async handleTreeGet(
    params: TreeGetParams,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<TreeGetYamlResult | TreeGetTextResult | TreeGetJsonResult> {
    const { rootId, depth } = params;
    const full = params.full === true;
    const format = params.format ?? DEFAULT_TREE_FORMAT;

    return this.withApp(params, signal, async (app) => {
      const {
        raw: tree,
        snapshotId,
        snapshotPath,
      } = rootId === undefined
        ? await this.capture(app, timeoutMs, signal)
        : this.registry.snapshotStore(app).resolve(app.connection, rootId);
      const options = { full, depth, explicitRoot: rootId !== undefined, snapshotPath };
      if (format === "json")
        return { ...serializeTreeJson(snapshotId, tree, options), snapshotPath };
      return {
        snapshotId,
        snapshotPath,
        ...(format === "text"
          ? { text: serializeTreeText(snapshotId, tree, options) }
          : { yaml: serializeTreeYaml(snapshotId, tree, options) }),
        ...(tree.truncated ? { truncated: true } : {}),
      };
    });
  }

  private async handleFind(
    params: FindParams,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<FindResult> {
    if (
      params.text === undefined &&
      params.className === undefined &&
      params.testId === undefined
    ) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        "find needs at least one of text, --class or --id",
      );
    }
    return this.withApp(params, signal, async (app) => {
      const { raw, snapshotId, snapshotPath } =
        this.registry.snapshotStore(app).current(app.connection) ??
        (await this.capture(app, timeoutMs, signal));
      return { snapshotId, snapshotPath, matches: findNodes(raw, params) };
    });
  }
}
