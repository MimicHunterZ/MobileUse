import { chmodSync, existsSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import {
  isUiGetTreeResult,
  type JsonValue,
  PROTOCOL_VERSION,
  type RpcRequest,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { AdbBackend, type DeviceDiscoveryBackend } from "./adb-backend.ts";
import { AppLink } from "./app-link.ts";
import { parseDurationMs } from "./duration.ts";
import { LockManager } from "./lock-manager.ts";
import { ensureMuseHome, type MusePaths, resolveMusePaths } from "./paths.ts";
import { Registry } from "./registry.ts";
import { serializeTreeJson, serializeTreeYaml } from "./tree-service.ts";

export const MUSED_VERSION = "0.1.0";

export interface MusedServerOptions {
  paths?: MusePaths;
  backend?: DeviceDiscoveryBackend;
  pollIntervalMs?: number;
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
      pollIntervalMs: options.pollIntervalMs,
    });
    this.onStopRequested = options.onStopRequested;
  }

  public async start(): Promise<void> {
    ensureMuseHome(this.paths);
    if (existsSync(this.paths.socketPath)) {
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
    const params = req.params ?? {};

    // Protocol version check for CLI handshake
    if (req.method === "cli.hello") {
      const clientProtocol = params.protocol;
      if (clientProtocol !== PROTOCOL_VERSION) {
        throw new RpcProtocolError(
          "PROTOCOL_MISMATCH",
          `CLI protocol ${String(clientProtocol)} is incompatible with mused protocol ${PROTOCOL_VERSION}`,
          { expectedProtocol: PROTOCOL_VERSION },
        );
      }
      return {
        protocol: PROTOCOL_VERSION,
        daemonVersion: MUSED_VERSION,
      };
    }

    switch (req.method) {
      case "daemon.status":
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

      case "daemon.stop":
        // Reply first, then schedule graceful shutdown on next tick
        setImmediate(() => {
          void this.stop().finally(() => {
            this.onStopRequested?.();
          });
        });
        return { stopping: true };

      case "devices.list": {
        await this.appLink.refreshNow();
        const devices = this.registry.listDevices().map((d) => ({
          id: d.id,
          platform: d.platform,
          model: d.model,
          osVersion: d.osVersion,
          state: d.state,
          lock: this.locks.getLockForDevice(d.id),
        }));
        return { devices } as unknown as JsonValue;
      }

      case "apps.list": {
        await this.appLink.refreshNow();
        const deviceId = typeof params.device === "string" ? params.device : undefined;
        return {
          apps: this.registry.listApps(deviceId),
        } as unknown as JsonValue;
      }

      case "lock.acquire": {
        await this.appLink.refreshNow();
        const explicitDevice = typeof params.device === "string" ? params.device : undefined;
        const dev = this.registry.resolveSingleDevice(explicitDevice);
        const ttlMs =
          typeof params.ttl === "string" ? parseDurationMs(params.ttl, "ttl") : undefined;
        const note = typeof params.note === "string" ? params.note : undefined;
        const view = this.locks.acquire(dev.id, { ttlMs, note });
        return view as unknown as JsonValue;
      }

      case "lock.release": {
        const force = params.force === true;
        const lockId = typeof params.lock === "string" ? params.lock : undefined;
        let deviceId = typeof params.device === "string" ? params.device : undefined;
        if (force && !deviceId) {
          await this.appLink.refreshNow();
          deviceId = this.registry.resolveSingleDevice().id;
        }
        return this.locks.release({ lockId, deviceId, force }) as unknown as JsonValue;
      }

      case "lock.list":
        return { locks: this.locks.list() } as unknown as JsonValue;

      case "tree.get":
        return this.handleTreeGet(params, signal);

      default:
        throw new RpcProtocolError("UNSUPPORTED", `Unknown mused method: ${req.method}`);
    }
  }

  private async handleTreeGet(
    params: Record<string, JsonValue>,
    signal: AbortSignal,
  ): Promise<JsonValue> {
    const lockId = typeof params.lock === "string" ? params.lock : undefined;
    const explicitDevice = typeof params.device === "string" ? params.device : undefined;
    const explicitApp = typeof params.app === "string" ? params.app : undefined;
    const full = params.full === true;
    const format = params.format === "json" ? "json" : "yaml";

    let rootId: number | undefined;
    if (params.rootId !== undefined) {
      if (
        typeof params.rootId !== "number" ||
        !Number.isInteger(params.rootId) ||
        params.rootId <= 0
      ) {
        throw new RpcProtocolError("INVALID_ARGS", "rootId must be a positive integer");
      }
      rootId = params.rootId;
    }

    let depth: number | undefined;
    if (params.depth !== undefined) {
      if (typeof params.depth !== "number" || !Number.isInteger(params.depth) || params.depth < 1) {
        throw new RpcProtocolError("INVALID_ARGS", "--depth must be an integer >= 1");
      }
      depth = params.depth;
    }

    // Validate & renew lock, resolving bound device
    const deviceId = this.locks.requireAndRenew(lockId, explicitDevice);

    return this.locks.enqueue(deviceId, async () => {
      // Refresh if no app currently known on this device
      if (this.registry.listApps(deviceId).length === 0) {
        await this.appLink.refreshNow();
      }
      const app = this.registry.resolveApp(deviceId, explicitApp);
      const uiModule = app.hello.modules.find((m) => m.name === "ui");
      if (!uiModule?.methods.includes("getTree")) {
        throw new RpcProtocolError(
          "UNSUPPORTED",
          `App ${app.appId} does not declare ui.getTree capability`,
        );
      }

      const sdkParams: Record<string, JsonValue> = {
        includeHidden: true,
        ...(rootId !== undefined ? { rootId } : {}),
      };

      const rawResult = await app.connection.request("ui.getTree", sdkParams, {
        timeoutMs: 10_000,
        signal,
      });

      if (!isUiGetTreeResult(rawResult)) {
        throw new RpcProtocolError(
          "PROTOCOL_MISMATCH",
          "SDK ui.getTree returned payload violating protocol schema",
        );
      }

      const snap = this.registry.snapshots.save(
        this.registry.appSnapshotKey(app),
        rawResult,
        rootId,
      );

      if (format === "json") {
        return serializeTreeJson(snap.snapshotId, rawResult, {
          full,
          depth,
          explicitRoot: rootId !== undefined,
        }) as unknown as JsonValue;
      }

      const yaml = serializeTreeYaml(snap.snapshotId, rawResult, {
        full,
        depth,
        explicitRoot: rootId !== undefined,
      });
      return {
        snapshotId: snap.snapshotId,
        yaml,
        ...(rawResult.truncated ? { truncated: true } : {}),
      } as unknown as JsonValue;
    });
  }
}
