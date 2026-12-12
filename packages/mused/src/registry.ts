import { randomUUID } from "node:crypto";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import type {
  AppView,
  SessionHelloParams,
  UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice, ForwardHandle } from "./adb-backend.ts";
import { RefSpace } from "./ref-space.ts";
import { serializeTreeJson, type TreeSnapshot } from "./tree-service.ts";

const MAX_SNAPSHOT_FILES = 20;

export interface ConnectedApp {
  /** Stable key for socket connection (`<deviceId>:<socketName>`). */
  socketKey: string;
  deviceId: string;
  appId: string;
  pid: number;
  hello: SessionHelloParams;
  connection: RpcConnection;
  forward?: ForwardHandle;
}

export type AppSummaryView = AppView;

export class Registry {
  private readonly devices = new Map<string, DiscoveredDevice>();
  private readonly appsBySocketKey = new Map<string, ConnectedApp>();
  private readonly snapshots = new Map<string, TreeSnapshot>();
  private readonly sequences = new Map<string, number>();
  /** Keyed by `<deviceId>/<appId>` (no pid) so numbering keeps increasing across App restarts. */
  private readonly refSpaces = new Map<string, RefSpace>();

  public updateDevices(list: DiscoveredDevice[]): void {
    const nextIds = new Set(list.map((d) => d.id));
    for (const existingId of this.devices.keys()) {
      if (!nextIds.has(existingId)) {
        this.devices.delete(existingId);
      }
    }
    for (const dev of list) {
      this.devices.set(dev.id, dev);
    }
  }

  public listDevices(): DiscoveredDevice[] {
    return [...this.devices.values()];
  }

  public getDevice(deviceId: string): DiscoveredDevice | undefined {
    return this.devices.get(deviceId);
  }

  public resolveSingleDevice(explicitDeviceId?: string): DiscoveredDevice {
    if (explicitDeviceId) {
      const found = this.devices.get(explicitDeviceId);
      if (!found) {
        throw new RpcProtocolError("NOT_FOUND", `Device "${explicitDeviceId}" not found`, {
          kind: "device",
          deviceId: explicitDeviceId,
        });
      }
      return found;
    }

    const online = [...this.devices.values()].filter((d) => d.state === "online");
    if (online.length === 0) {
      throw new RpcProtocolError("NOT_FOUND", "No online devices connected", {
        kind: "device",
      });
    }
    if (online.length > 1) {
      throw new RpcProtocolError("AMBIGUOUS", "Multiple devices connected; specify -d/--device", {
        devices: online.map((d) => d.id),
      });
    }
    const single = online[0];
    if (!single) {
      throw new RpcProtocolError("NOT_FOUND", "No online devices connected", {
        kind: "device",
      });
    }
    return single;
  }

  public registerApp(app: ConnectedApp): void {
    const prev = this.appsBySocketKey.get(app.socketKey);
    if (prev && prev !== app) {
      this.unregisterApp(app.socketKey);
    }
    this.appsBySocketKey.set(app.socketKey, app);
  }

  /** Drops the app and releases its connection and forward. Safe to call repeatedly. */
  public unregisterApp(socketKey: string): void {
    const existing = this.appsBySocketKey.get(socketKey);
    if (!existing) return;
    this.appsBySocketKey.delete(socketKey);
    const space = this.refSpaces.get(`${existing.deviceId}/${existing.appId}`);
    if (space?.hasSnapshot(existing.connection)) {
      this.invalidateSnapshot(existing);
    }
    existing.connection.close();
    void existing.forward?.close();
  }

  public hasSocketKey(socketKey: string): boolean {
    return this.appsBySocketKey.has(socketKey);
  }

  public listApps(deviceId?: string): AppSummaryView[] {
    const all = [...this.appsBySocketKey.values()].filter(
      (a) => !deviceId || a.deviceId === deviceId,
    );
    // Count how many processes share (deviceId, appId) to decide whether to append :<pid>
    const counts = new Map<string, number>();
    for (const app of all) {
      const k = `${app.deviceId}/${app.appId}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    return all.map((app) => {
      const base = `${app.deviceId}/${app.appId}`;
      const target = (counts.get(base) ?? 0) > 1 ? `${base}:${app.pid}` : base;
      return {
        target,
        deviceId: app.deviceId,
        appId: app.appId,
        name: app.hello.app.name,
        version: app.hello.app.version,
        pid: app.pid,
        platform: app.hello.sdk.platform,
        modules: app.hello.modules.map((m) => m.name),
      };
    });
  }

  public resolveApp(deviceId: string, explicitApp?: string): ConnectedApp {
    const candidates = [...this.appsBySocketKey.values()].filter((a) => a.deviceId === deviceId);
    if (candidates.length === 0) {
      throw new RpcProtocolError(
        "NOT_FOUND",
        `No MobileUse-enabled app connected on device ${deviceId}`,
        { kind: "app", deviceId },
      );
    }

    if (!explicitApp) {
      if (candidates.length === 1 && candidates[0]) {
        return candidates[0];
      }
      throw new RpcProtocolError(
        "AMBIGUOUS",
        `Multiple apps connected on ${deviceId}; specify -a/--app`,
        {
          apps: candidates.map((a) => `${a.appId}:${a.pid}`),
        },
      );
    }

    // Match `<appId>`, `<appId>:<pid>`, or `<deviceId>/<appId>[:<pid>]`
    const normalized = explicitApp.startsWith(`${deviceId}/`)
      ? explicitApp.slice(deviceId.length + 1)
      : explicitApp;
    const matched = candidates.filter(
      (a) => a.appId === normalized || `${a.appId}:${a.pid}` === normalized,
    );
    if (matched.length === 0) {
      throw new RpcProtocolError(
        "NOT_FOUND",
        `App "${explicitApp}" not connected on device ${deviceId}`,
        { kind: "app", deviceId, appId: explicitApp },
      );
    }
    if (matched.length > 1) {
      throw new RpcProtocolError(
        "AMBIGUOUS",
        `Multiple processes match "${explicitApp}"; specify <appId>:<pid>`,
        {
          apps: matched.map((a) => `${a.appId}:${a.pid}`),
        },
      );
    }
    const single = matched[0];
    if (!single) {
      throw new RpcProtocolError("NOT_FOUND", `App "${explicitApp}" not found`, { kind: "app" });
    }
    return single;
  }

  public invalidateSnapshot(app: ConnectedApp): void {
    this.refSpace(app).invalidate();
    this.snapshots.delete(this.appSnapshotKey(app));
  }

  public currentSnapshot(app: ConnectedApp): TreeSnapshot | undefined {
    if (this.refSpace(app).hasSnapshot(app.connection))
      return this.snapshots.get(this.appSnapshotKey(app));
  }

  public async saveSnapshot(
    app: ConnectedApp,
    raw: UiGetTreeResult,
    dir: string,
    signal: AbortSignal,
  ): Promise<TreeSnapshot> {
    const key = this.appSnapshotKey(app);
    const seq = (this.sequences.get(key) ?? 0) + 1;
    const snapshotId = `snap_${String(seq).padStart(2, "0")}`;
    const capturedAt = Date.now();
    const snapshotPath = resolve(dir, `tree-${capturedAt}-${randomUUID()}.json`);
    const data = { capturedAt, ...serializeTreeJson(snapshotId, raw, { full: true }) };
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(snapshotPath, JSON.stringify(data), { flag: "wx", mode: 0o600, signal });
    signal.throwIfAborted();
    if (!this.refSpace(app).hasSnapshot(app.connection))
      throw new RpcProtocolError("DISCONNECTED", "App disconnected during capture");
    const snap = { snapshotId, snapshotPath, raw };
    this.sequences.set(key, seq);
    this.snapshots.set(key, snap);
    void this.pruneSnapshots(dir).catch(() => {});
    return snap;
  }

  private async pruneSnapshots(dir: string): Promise<void> {
    const files = (await readdir(dir))
      .filter((name) => /^tree-\d{13}-[a-f0-9-]{36}\.json$/.test(name))
      .sort()
      .reverse();
    const active = new Set(Array.from(this.snapshots.values(), (s) => s.snapshotPath));
    for (const name of files.slice(MAX_SNAPSHOT_FILES)) {
      const path = resolve(dir, name);
      if (!active.has(path)) await unlink(path).catch(() => {});
    }
  }

  public refSpace(app: ConnectedApp): RefSpace {
    const key = `${app.deviceId}/${app.appId}`;
    let space = this.refSpaces.get(key);
    if (!space) {
      space = new RefSpace();
      this.refSpaces.set(key, space);
    }
    return space;
  }

  private appSnapshotKey(app: ConnectedApp): string {
    return `${app.deviceId}/${app.appId}`;
  }

  public closeAll(): void {
    for (const key of [...this.appsBySocketKey.keys()]) {
      this.unregisterApp(key);
    }
  }
}
