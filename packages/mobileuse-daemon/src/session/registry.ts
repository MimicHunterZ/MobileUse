import { hash } from "node:crypto";
import { join } from "node:path";
import {
  type AppProtocolMismatch,
  type AppView,
  SdkModule,
  type SessionHelloParams,
  type SessionKeyboardParams,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice, ForwardHandle } from "../discovery/device.ts";
import { resolveMobileUsePaths } from "../paths.ts";
import { SnapshotStore } from "../snapshot/snapshot-store.ts";

export interface ConnectedApp {
  sessionId: string;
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

export function matchesApp(deviceId: string, selector: string | undefined) {
  const normalized = selector?.startsWith(`${deviceId}/`)
    ? selector.slice(deviceId.length + 1)
    : selector;
  return ({ appId, pid }: Pick<ConnectedApp, "appId" | "pid">) =>
    normalized === undefined ||
    (normalized !== "" && (normalized === appId || normalized === `${appId}:${pid}`));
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

function snapshotSegment(id: string): string {
  // Keep names distinct even on case-insensitive filesystems.
  const name = id.replace(/[A-Z]+/g, "~$&~");
  if (/^[\w-][\w.-]*$/.test(id) && !id.endsWith(".") && name.length <= 255) return name;
  return `@${hash("sha256", Buffer.from(id, "utf16le"))}`;
}

export function rejectIncompatibleApps(protocolMismatches: AppProtocolMismatch[]): void {
  if (!protocolMismatches.length) return;
  const message = protocolMismatches
    .map((m) => `${m.deviceId}/${m.appId}:${m.pid} — ${m.message}`)
    .join("\n");
  throw new RpcProtocolError("PROTOCOL_MISMATCH", message, { protocolMismatches });
}

export class Registry {
  private readonly devices = new Map<string, DiscoveredDevice>();
  private readonly appsBySocketKey = new Map<string, ConnectedApp>();
  private readonly stores = new Map<string, SnapshotStore>();
  private readonly artifactsDir: string;
  private readonly onDeviceDisconnected: ((deviceId: string) => void) | undefined;

  constructor(
    artifactsDir = resolveMobileUsePaths().artifactsDir,
    onDeviceDisconnected?: (deviceId: string) => void,
  ) {
    this.artifactsDir = artifactsDir;
    this.onDeviceDisconnected = onDeviceDisconnected;
  }

  public updateDevices(list: DiscoveredDevice[]): void {
    const next = new Map(list.map((device) => [device.id, device]));
    const disconnected: string[] = [];
    for (const [id, previous] of this.devices) {
      const current = next.get(id);
      if (!current) this.devices.delete(id);
      if (previous.state !== "online") continue;
      if (
        current?.state !== "online" ||
        current.platform !== previous.platform ||
        current.transportId !== previous.transportId
      ) {
        disconnected.push(id);
      }
    }
    for (const dev of list) {
      this.devices.set(dev.id, dev);
    }
    for (const id of disconnected) this.onDeviceDisconnected?.(id);
    for (const app of this.appsBySocketKey.values()) {
      if (app.hello.sdk.platform === "ios" && !this.devices.has(app.deviceId)) {
        this.unregisterApp(app.socketKey);
      }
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
    this.stores.get(this.appSnapshotKey(existing))?.invalidate(existing.connection);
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
    const matches = matchesApp(deviceId, explicitApp);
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
    const key = this.appSnapshotKey(app);
    let store = this.stores.get(key);
    if (!store) {
      store = new SnapshotStore(join(this.artifactsDir, key));
      this.stores.set(key, store);
    }
    return store;
  }

  private appSnapshotKey(app: ConnectedApp): string {
    return join(snapshotSegment(app.deviceId), snapshotSegment(app.appId));
  }

  public closeAll(): void {
    for (const key of [...this.appsBySocketKey.keys()]) {
      this.unregisterApp(key);
    }
  }
}
