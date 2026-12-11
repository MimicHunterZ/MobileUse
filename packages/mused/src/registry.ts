import type {
  AppView,
  SessionHelloParams,
  UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice, ForwardHandle } from "./adb-backend.ts";
import { RefSpace } from "./ref-space.ts";
import { SnapshotStore, type TreeSnapshot } from "./tree-service.ts";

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
  private readonly snapshots = new SnapshotStore();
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
    this.snapshots.clearApp(this.appSnapshotKey(existing));
    const space = this.refSpaces.get(`${existing.deviceId}/${existing.appId}`);
    if (space?.hasSnapshot(existing.connection)) {
      space.invalidate();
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

  public saveSnapshot(app: ConnectedApp, raw: UiGetTreeResult, rootId?: number): TreeSnapshot {
    return this.snapshots.save(this.appSnapshotKey(app), raw, rootId);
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
    return `${app.deviceId}/${app.appId}:${app.pid}`;
  }

  public closeAll(): void {
    for (const key of [...this.appsBySocketKey.keys()]) {
      this.unregisterApp(key);
    }
  }
}
