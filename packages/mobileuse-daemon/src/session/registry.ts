import {
  type AppProtocolMismatch,
  type AppView,
  SdkModule,
  type SessionHelloParams,
  type SessionKeyboardParams,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice, ForwardHandle } from "../discovery/device.ts";
import { DeviceDirectory } from "../discovery/device-directory.ts";
import { resolveMobileUsePaths } from "../paths.ts";
import type { SnapshotStore } from "../snapshot/snapshot-store.ts";
import { SnapshotStores } from "../snapshot/snapshot-stores.ts";

export interface ConnectedApp {
  socketKey: string;
  deviceId: string;
  appId: string;
  pid: number;
  hello: SessionHelloParams;
  foreground: boolean;
  keyboard?: SessionKeyboardParams;
  connection: RpcConnection;
  forward?: ForwardHandle;
}

export function hasUiMethod(app: ConnectedApp, method: string): boolean {
  return app.hello.modules.some((m) => m.name === SdkModule.UI.NAME && m.methods.includes(method));
}

export function requireForeground(app: ConnectedApp): void {
  if (!app.foreground) {
    throw new RpcProtocolError(
      "APP_NOT_FOREGROUND",
      `App ${app.appId}:${app.pid} is in the background`,
    );
  }
}

export type AppSummaryView = AppView;

export function rejectIncompatibleApps(protocolMismatches: AppProtocolMismatch[]): void {
  if (!protocolMismatches.length) return;
  const message = protocolMismatches
    .map((m) => `${m.deviceId}/${m.appId}:${m.pid} — ${m.message}`)
    .join("\n");
  throw new RpcProtocolError("PROTOCOL_MISMATCH", message, { protocolMismatches });
}

export class Registry {
  private readonly appsBySocketKey = new Map<string, ConnectedApp>();
  public readonly devices = new DeviceDirectory(() => {
    for (const app of this.appsBySocketKey.values()) {
      if (app.hello.sdk.platform === "ios" && !this.devices.getDevice(app.deviceId)) {
        this.unregisterApp(app.socketKey);
      }
    }
  });
  public readonly snapshots: SnapshotStores;

  constructor(artifactsDir = resolveMobileUsePaths().artifactsDir) {
    this.snapshots = new SnapshotStores(artifactsDir);
  }

  public updateDevices(list: DiscoveredDevice[]): void {
    this.devices.updateDevices(list);
  }

  public listDevices(): DiscoveredDevice[] {
    return this.devices.listDevices();
  }

  public getDevice(deviceId: string): DiscoveredDevice | undefined {
    return this.devices.getDevice(deviceId);
  }

  public resolveSingleDevice(explicitDeviceId?: string): DiscoveredDevice {
    return this.devices.resolveSingleDevice(explicitDeviceId);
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
    this.snapshots.invalidate(existing);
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
        foreground: app.foreground,
        modules: app.hello.modules.map((m) => m.name),
      };
    });
  }

  public resolveApp(
    deviceId: string,
    explicitApp?: string,
    mismatches: readonly AppProtocolMismatch[] = [],
  ): ConnectedApp {
    const candidates = [...this.appsBySocketKey.values()].filter((a) => a.deviceId === deviceId);
    const normalized = explicitApp?.startsWith(`${deviceId}/`)
      ? explicitApp.slice(deviceId.length + 1)
      : explicitApp;
    const matches = ({ appId, pid }: Pick<ConnectedApp, "appId" | "pid">) =>
      normalized === undefined ||
      (normalized !== "" && (appId === normalized || `${appId}:${pid}` === normalized));
    const matched = candidates.filter(matches);
    const [single] = matched;
    if (!single) {
      rejectIncompatibleApps(mismatches.filter((m) => m.deviceId === deviceId && matches(m)));
      if (explicitApp === undefined || candidates.length === 0) {
        throw new RpcProtocolError(
          "NOT_FOUND",
          `No MobileUse-enabled app connected on device ${deviceId}`,
          { kind: "app", deviceId },
        );
      }
      throw new RpcProtocolError(
        "NOT_FOUND",
        `App "${explicitApp}" not connected on device ${deviceId}`,
        { kind: "app", deviceId, appId: explicitApp },
      );
    }
    if (matched.length > 1) {
      throw new RpcProtocolError(
        "AMBIGUOUS",
        explicitApp === undefined
          ? `Multiple apps connected on ${deviceId}; specify -a/--app`
          : `Multiple processes match "${explicitApp}"; specify <appId>:<pid>`,
        { apps: matched.map((a) => `${a.appId}:${a.pid}`) },
      );
    }
    return single;
  }

  public snapshotStore(app: ConnectedApp): SnapshotStore {
    return this.snapshots.snapshotStore(app);
  }

  public closeAll(): void {
    for (const key of [...this.appsBySocketKey.keys()]) {
      this.unregisterApp(key);
    }
  }
}
