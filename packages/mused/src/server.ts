import { chmodSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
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
  type DevicesListResult,
  EmptyParamsSchema,
  type FindParams,
  FindParamsSchema,
  type FindResult,
  isUiGetTreeResult,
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
  type TreeGetJsonResult,
  type TreeGetParams,
  TreeGetParamsSchema,
  type TreeGetYamlResult,
  type UiGetTreeResult,
  validateSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { AdbBackend, type DeviceDiscoveryBackend } from "./adb-backend.ts";
import { AppLink } from "./app-link.ts";
import { parseDurationMs } from "./duration.ts";
import { findNodes } from "./find.ts";
import { LockManager } from "./lock-manager.ts";
import { ensureMuseHome, type MusePaths, resolveMusePaths } from "./paths.ts";
import { type ConnectedApp, Registry } from "./registry.ts";
import { serializeTreeJson, serializeTreeYaml } from "./tree-service.ts";

export const MUSED_VERSION = "0.1.0";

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

  private readonly onStopRequested?: () => void;
  private server?: Server;
  private readonly cliConnections = new Set<RpcConnection>();
  private startedAt = 0;

  constructor(options: MusedServerOptions = {}) {
    this.paths = options.paths ?? resolveMusePaths();
    this.registry = new Registry();
    this.locks = new LockManager();
    const backend = options.backend ?? new AdbBackend();
    this.appLink = new AppLink(backend, this.registry, {
      daemonVersion: MUSED_VERSION,
    });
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
    | TreeGetYamlResult
    | TreeGetJsonResult
    | FindResult
  > {
    const method = req.method;
    const noParams = () => parseParams(EmptyParamsSchema, req.params, method);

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
        await this.appLink.scanApps();
        return { apps: this.registry.listApps(params.device) };
      }

      case DaemonMethod.LOCK_ACQUIRE: {
        const params = parseParams<LockAcquireParams>(LockAcquireParamsSchema, req.params, method);
        await this.appLink.scanApps();
        const dev = this.registry.resolveSingleDevice(params.device);
        const ttlMs = params.ttl !== undefined ? parseDurationMs(params.ttl, "ttl") : undefined;
        return this.locks.acquire(dev.id, { ttlMs, note: params.note });
      }

      case DaemonMethod.LOCK_RELEASE: {
        const params = parseParams<LockReleaseParams>(LockReleaseParamsSchema, req.params, method);
        const force = params.force === true;
        let deviceId = params.device;
        if (force && !deviceId) {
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

      case DaemonMethod.FIND: {
        const params = parseParams<FindParams>(FindParamsSchema, req.params, method);
        const timeoutMs = req.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
        return this.handleFind(params, timeoutMs, signal);
      }

      default:
        throw new RpcProtocolError("UNSUPPORTED", `Unknown mused method: ${method}`);
    }
  }

  /** Validates & renews the lock, then runs `fn` on the device queue with the resolved app. */
  private withApp<T>(
    params: { lock?: string; device?: string; app?: string },
    fn: (app: ConnectedApp) => Promise<T>,
  ): Promise<T> {
    const deviceId = this.locks.requireAndRenew(params.lock, params.device);
    return this.locks.enqueue(deviceId, async () => {
      let app: ConnectedApp;
      try {
        app = this.registry.resolveApp(deviceId, params.app);
      } catch (err) {
        if (err instanceof RpcProtocolError && err.code === "NOT_FOUND") {
          await this.appLink.scanApps();
          app = this.registry.resolveApp(deviceId, params.app);
        } else {
          throw err;
        }
      }
      const [moduleName, methodName] = SdkMethod.UI_GET_TREE.split(".");
      const uiModule = app.hello.modules.find((m) => m.name === moduleName);
      if (!methodName || !uiModule?.methods.includes(methodName)) {
        throw new RpcProtocolError(
          "UNSUPPORTED",
          `App ${app.appId} does not declare ui.getTree capability`,
        );
      }
      return fn(app);
    });
  }

  /**
   * Fetches a tree and rewrites its snapshot-local ids into global refs (see RefSpace):
   * - `full`: starts a new snapshot;
   * - `subtree`: continues the current snapshot rooted at `ref`;
   * - `extend`: continues the current snapshot, or starts one when there is none.
   */
  private async fetchTree(
    app: ConnectedApp,
    mode: { kind: "full" } | { kind: "subtree"; ref: number } | { kind: "extend" },
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<UiGetTreeResult> {
    const space = this.registry.refSpace(app);
    const owner = app.connection;
    const sdkParams: Record<string, JsonValue> = { includeHidden: true };
    let fresh = false;
    if (mode.kind === "subtree") {
      sdkParams.rootId = space.toLocal(owner, mode.ref);
    } else if (mode.kind === "extend" && space.hasSnapshot(owner)) {
      sdkParams.keepRefs = true;
    } else {
      fresh = true;
      space.invalidate();
    }

    let rawResult: JsonValue;
    try {
      rawResult = await app.connection.request(SdkMethod.UI_GET_TREE, sdkParams, {
        timeoutMs: Math.max(1, timeoutMs - SDK_TIMEOUT_MARGIN_MS),
        signal,
      });
    } catch (err) {
      if (err instanceof RpcProtocolError && mode.kind === "subtree") {
        const ref = `@${mode.ref}`;
        if (err.code === "STALE_REF") {
          space.invalidate();
          throw new RpcProtocolError(
            "STALE_REF",
            `${ref} is stale: the app has no snapshot; run tree`,
            { ref },
          );
        }
        if (err.code === "NOT_FOUND") {
          throw new RpcProtocolError("NOT_FOUND", `${ref} no longer exists or is detached`, {
            kind: "node",
            ref,
          });
        }
      }
      throw err;
    }

    if (!isUiGetTreeResult(rawResult)) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        "SDK ui.getTree returned payload violating protocol schema",
      );
    }
    if (fresh) space.begin(owner);
    return space.globalize(rawResult);
  }

  private async handleTreeGet(
    params: TreeGetParams,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<TreeGetYamlResult | TreeGetJsonResult> {
    const { rootId, depth } = params;
    const full = params.full === true;
    const format = params.format ?? "yaml";

    return this.withApp(params, async (app) => {
      const mode =
        rootId !== undefined
          ? { kind: "subtree" as const, ref: rootId }
          : { kind: "full" as const };
      const tree = await this.fetchTree(app, mode, timeoutMs, signal);
      const snap = this.registry.saveSnapshot(app, tree, rootId);
      const options = { full, depth, explicitRoot: rootId !== undefined };

      if (format === "json") {
        return serializeTreeJson(snap.snapshotId, tree, options);
      }
      return {
        snapshotId: snap.snapshotId,
        yaml: serializeTreeYaml(snap.snapshotId, tree, options),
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
    return this.withApp(params, async (app) => {
      const tree = await this.fetchTree(app, { kind: "extend" }, timeoutMs, signal);
      return { matches: findNodes(tree, params) };
    });
  }
}
