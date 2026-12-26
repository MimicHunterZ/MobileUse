import {
  appendFileSync,
  chmodSync,
  existsSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createConnection, createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import {
  DaemonMethod,
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  daemonContracts,
  type JsonValue,
  matchesInputError,
  PROTOCOL_VERSION,
  type RpcRequest,
  validateSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import { MOBILEUSE_DAEMON_VERSION } from "./client.ts";
import { AdbBackend, type DeviceDiscoveryBackend } from "./discovery/adb-backend.ts";
import { SimctlBackend } from "./discovery/simctl-backend.ts";
import { parseDurationMs } from "./duration.ts";
import { executeEval } from "./eval/execute.ts";
import type { FlutterEvalHost } from "./eval/flutter.ts";
import { FrontendServerPool } from "./eval/flutter-frontend.ts";
import { bindDeviceInput } from "./input/input-dispatch.ts";
import { InputRouter } from "./input/input-router.ts";
import { LiveResolver } from "./input/live-resolver.ts";
import { LockManager } from "./lock-manager.ts";
import { logBudget } from "./logs/buffer.ts";
import { DeviceLogs } from "./logs/device-logs.ts";
import type { LogSink, LogStream } from "./logs/platform/types.ts";
import { ensureMobileUseHome, type MobileUsePaths, resolveMobileUsePaths } from "./paths.ts";
import { AppLink } from "./session/app-link.ts";
import { Registry, rejectIncompatibleApps } from "./session/registry.ts";
import { SnapshotQuery } from "./snapshot/snapshot-query.ts";

const daemonMethods = Object.values(DaemonMethod);
const DEFAULT_COMMAND_TIMEOUT_MS = 10_000;
const FRONTEND_IDLE_TTL_MS = 120_000;

type DaemonHandlers = {
  [M in DaemonMethodName]: (
    params: DaemonParams<M>,
    timeoutMs: number,
    signal: AbortSignal,
    reply: RpcReplyOptions,
    requestId: string,
  ) => Promise<DaemonResult<M>>;
};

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

export interface MobileUseDaemonServerOptions {
  paths?: MobileUsePaths;
  backend?: DeviceDiscoveryBackend;
  onStopRequested?: () => void;
}

export class MobileUseDaemonServer {
  public readonly paths: MobileUsePaths;
  public readonly registry: Registry;
  public readonly locks: LockManager;
  public readonly appLink: AppLink;

  private readonly snapshotQuery: SnapshotQuery;
  private readonly openLogs: (deviceId: string, sink: LogSink) => LogStream;
  private readonly input: ReturnType<typeof bindDeviceInput>;
  private readonly flutterEvalHost: FlutterEvalHost;
  private readonly onStopRequested: MobileUseDaemonServerOptions["onStopRequested"];
  private server: Server | undefined;
  private stopping?: Promise<void>;
  private readonly evaluations = new Set<ReturnType<typeof executeEval>>();
  private readonly cliConnections = new Set<RpcConnection>();
  private startedAt = 0;

  constructor(options: MobileUseDaemonServerOptions = {}) {
    this.paths = options.paths ?? resolveMobileUsePaths();
    this.locks = new LockManager();
    this.registry = new Registry(this.paths.artifactsDir, (id) =>
      this.locks.deviceDisconnected(id),
    );
    const backend = options.backend ?? new AdbBackend("adb", this.paths.homeDir);
    const simulators =
      !options.backend && process.platform === "darwin" ? new SimctlBackend() : undefined;
    this.openLogs = (deviceId, sink) => {
      const device = this.registry.getDevice(deviceId);
      if (device?.state !== "online")
        throw new RpcProtocolError("DISCONNECTED", "Log device offline");
      if (device.platform === "android" && backend.openLogs) return backend.openLogs(device, sink);
      if (device.platform === "ios" && simulators) return simulators.openLogs(device, sink);
      throw new RpcProtocolError("UNSUPPORTED", "No platform log stream for this device");
    };
    this.appLink = new AppLink(backend, this.registry, {
      daemonVersion: MOBILEUSE_DAEMON_VERSION,
      ...(simulators && { simulators }),
    });
    this.snapshotQuery = new SnapshotQuery(this.locks, this.registry, this.appLink);
    this.input = bindDeviceInput(
      this.locks,
      new InputRouter(this.registry, this.appLink, new LiveResolver(this.registry)),
      this.registry,
      backend.input,
      simulators?.input,
    );
    this.flutterEvalHost = {
      cacheDir: join(this.paths.homeDir, "cache", "flutter"),
      frontendPool: new FrontendServerPool(FRONTEND_IDLE_TTL_MS),
      ...(backend.openTcpForward && {
        openAndroidTcpForward: backend.openTcpForward.bind(backend),
      }),
      ...(backend.runAdb && { runAdb: backend.runAdb.bind(backend) }),
      ...(simulators && { getIosAppContainer: simulators.getAppContainer.bind(simulators) }),
    };
    this.onStopRequested = options.onStopRequested;
  }

  public async start(): Promise<void> {
    ensureMobileUseHome(this.paths);
    if (existsSync(this.paths.socketPath)) {
      if (await isSocketAlive(this.paths.socketPath)) {
        throw new Error(
          `Another mobileuse-daemon is already listening on ${this.paths.socketPath}`,
        );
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

  public stop(): Promise<void> {
    this.stopping ??= this.shutdown();
    return this.stopping;
  }

  private async shutdown(): Promise<void> {
    for (const conn of [...this.cliConnections]) {
      conn.close();
    }
    this.cliConnections.clear();

    if (this.server) {
      const srv = this.server;
      this.server = undefined;
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }

    await this.locks.close();
    await Promise.allSettled(this.evaluations);
    await this.appLink.stop();
    this.flutterEvalHost.frontendPool.dispose();

    // server.close() already unlinked its socket. A successor may now own both paths.
    try {
      if (readFileSync(this.paths.pidPath, "utf8").trim() === String(process.pid))
        unlinkSync(this.paths.pidPath);
    } catch {
      // The PID file is optional.
    }
  }

  private handleCliSocket(socket: Socket): void {
    const conn = new RpcConnection(socket, {
      onClose: () => {
        this.cliConnections.delete(conn);
      },
    });
    this.cliConnections.add(conn);

    conn.onRequest((req, signal, reply) => {
      const method = daemonMethods.find((name) => name === req.method);
      if (method === undefined) {
        throw new RpcProtocolError("UNSUPPORTED", `Unknown mobileuse-daemon method: ${req.method}`);
      }
      return this.dispatchCliRequest(method, req, signal, reply) as Promise<JsonValue>;
    });
  }

  private dispatchCliRequest<M extends DaemonMethodName>(
    method: M,
    req: RpcRequest,
    signal: AbortSignal,
    reply: RpcReplyOptions,
  ): Promise<DaemonResult<M>> {
    const checked = validateSchema<DaemonParams<M>>(
      daemonContracts[method].params,
      req.params ?? {},
    );
    if (!checked.ok) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `Invalid params for ${method}: ${checked.errors.join("; ")}`,
        method === DaemonMethod.INPUT
          ? { delivery: "not_sent" }
          : method === DaemonMethod.EVAL
            ? { execution: "not_started" }
            : undefined,
      );
    }
    return this.handlers[method](
      checked.value,
      req.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS,
      signal,
      reply,
      req.id,
    );
  }

  private readonly handlers: DaemonHandlers = {
    [DaemonMethod.CLI_HELLO]: async (params) => {
      if (params.protocol !== PROTOCOL_VERSION) {
        throw new RpcProtocolError(
          "PROTOCOL_MISMATCH",
          `CLI protocol ${params.protocol} is incompatible with mobileuse-daemon protocol ${PROTOCOL_VERSION}. Upgrade the CLI if outdated, or restart an outdated mobileuse-daemon with the matching CLI.`,
          { expectedProtocol: PROTOCOL_VERSION },
        );
      }
      return { protocol: PROTOCOL_VERSION, daemonVersion: MOBILEUSE_DAEMON_VERSION };
    },

    [DaemonMethod.DAEMON_STATUS]: async (_params, _timeoutMs, signal) => {
      await this.appLink.refreshDevices(undefined, signal);
      return {
        running: true,
        version: MOBILEUSE_DAEMON_VERSION,
        protocol: PROTOCOL_VERSION,
        pid: process.pid,
        uptimeMs: Date.now() - this.startedAt,
        devices: this.registry.listDevices().length,
        apps: this.registry.listApps().length,
        locks: this.locks.list().length,
      };
    },

    [DaemonMethod.DAEMON_STOP]: async () => {
      // Reply first, then schedule graceful shutdown on next tick
      setImmediate(() => {
        void this.stop().finally(() => {
          this.onStopRequested?.();
        });
      });
      return { stopping: true };
    },

    [DaemonMethod.DEVICES_LIST]: async (_params, _timeoutMs, signal) => {
      await this.appLink.refreshDevices(undefined, signal);
      const devices = this.registry.listDevices().map((d) => ({
        id: d.id,
        platform: d.platform,
        model: d.model,
        osVersion: d.osVersion,
        state: d.state,
        lock: this.locks.getLockForDevice(d.id),
      }));
      return { devices };
    },

    [DaemonMethod.APPS_LIST]: async (params, _timeoutMs, signal) => {
      const protocolMismatches = await this.appLink.scanApps(params.device, signal);
      const apps = this.registry.listApps(params.device);
      if (!apps.length) rejectIncompatibleApps(protocolMismatches);
      return protocolMismatches.length ? { apps, protocolMismatches } : { apps };
    },

    [DaemonMethod.LOCK_ACQUIRE]: async (params, _timeoutMs, signal) => {
      await this.appLink.refreshDevices(params.device, signal);
      signal.throwIfAborted();
      const dev = this.registry.resolveSingleDevice(params.device);
      const ttlMs = params.ttl !== undefined ? parseDurationMs(params.ttl, "ttl") : undefined;
      return this.locks.acquire(dev.id, {
        logs: new DeviceLogs(
          dev.id,
          dev.platform,
          logBudget(params),
          (sink) => this.openLogs(dev.id, sink),
          DEFAULT_COMMAND_TIMEOUT_MS,
        ),
        ...(ttlMs !== undefined && { ttlMs }),
        ...(params.note !== undefined && { note: params.note }),
      });
    },

    [DaemonMethod.LOCK_RELEASE]: async (params, _timeoutMs, signal) => {
      const force = params.force === true;
      let deviceId = params.device;
      if (force && !deviceId) {
        await this.appLink.refreshDevices(undefined, signal);
        signal.throwIfAborted();
        deviceId = this.registry.resolveSingleDevice().id;
      }
      return this.locks.release({
        ...(params.lock !== undefined && { lockId: params.lock }),
        ...(deviceId !== undefined && { deviceId }),
        force,
      });
    },

    [DaemonMethod.LOCK_LIST]: async () => {
      return { locks: this.locks.list() };
    },

    [DaemonMethod.LOGS]: (params, timeoutMs, signal, reply, id) => {
      const query = (logs: DeviceLogs, request: AbortSignal) =>
        logs.query(
          params,
          timeoutMs,
          request,
          id,
          (active) => this.appLink.resolveApp(logs.deviceId, params.app, active),
          reply,
        );
      if (!params.launch && !params.clear) return query(this.locks.logs(params), signal);
      return this.locks.enqueueLocked(params, signal, (_device, unlocked, logs) => {
        if (!logs)
          throw new RpcProtocolError("UNSUPPORTED", "Log collection unavailable on this device");
        return query(logs, AbortSignal.any([signal, unlocked]));
      });
    },

    [DaemonMethod.TREE_GET]: (params, timeoutMs, signal, reply) =>
      this.snapshotQuery.tree(params, timeoutMs, signal, reply),

    [DaemonMethod.INPUT]: async (params, timeoutMs, signal, reply) => {
      try {
        return await this.input(params, timeoutMs, signal, reply);
      } catch (error) {
        // The RPC layer discards replies once the caller has cancelled or disconnected.
        if (
          signal.aborted &&
          error instanceof RpcProtocolError &&
          matchesInputError(params.action, error.data) &&
          error.data.release === "unknown"
        ) {
          appendFileSync(
            join(this.paths.homeDir, "input-errors.log"),
            `${new Date().toISOString()} ${params.action} ${error.code} delivery=unknown release=unknown\n`,
            { mode: 0o600 },
          );
        }
        throw error;
      }
    },

    [DaemonMethod.EVAL]: async (params, timeoutMs, signal) => {
      const evaluation = executeEval(
        this.locks,
        this.registry,
        this.appLink,
        params,
        timeoutMs,
        signal,
        {
          flutter: this.flutterEvalHost,
        },
      );
      this.evaluations.add(evaluation);
      try {
        return await evaluation;
      } finally {
        this.evaluations.delete(evaluation);
      }
    },
    [DaemonMethod.LOCATE]: (params, timeoutMs, signal) =>
      this.snapshotQuery.locate(params, timeoutMs, signal),
    [DaemonMethod.FIND]: (params, timeoutMs, signal, reply) =>
      this.snapshotQuery.find(params, timeoutMs, signal, reply),
  };
}
