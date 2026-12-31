import { hash } from "node:crypto";
import { join } from "node:path";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { SnapshotStore } from "./snapshot-store.ts";

interface SnapshotOwner {
  deviceId: string;
  appId: string;
  connection: RpcConnection;
}

function snapshotSegment(id: string): string {
  // Keep names distinct even on case-insensitive filesystems.
  const name = id.replace(/[A-Z]+/g, "~$&~");
  if (/^[\w-][\w.-]*$/.test(id) && !id.endsWith(".") && name.length <= 255) return name;
  return `@${hash("sha256", Buffer.from(id, "utf16le"))}`;
}

export class SnapshotStores {
  private readonly stores = new Map<string, SnapshotStore>();
  private readonly artifactsDir: string;

  constructor(artifactsDir: string) {
    this.artifactsDir = artifactsDir;
  }

  public locateTarget(app: SnapshotOwner, ref: number) {
    return this.snapshotStore(app).locateTarget(app.connection, ref);
  }

  public invalidate(app: SnapshotOwner): void {
    this.stores.get(this.appSnapshotKey(app))?.invalidate(app.connection);
  }

  public snapshotStore(app: SnapshotOwner): SnapshotStore {
    const key = this.appSnapshotKey(app);
    let store = this.stores.get(key);
    if (!store) {
      store = new SnapshotStore(join(this.artifactsDir, key));
      this.stores.set(key, store);
    }
    return store;
  }

  private appSnapshotKey(app: SnapshotOwner): string {
    return join(snapshotSegment(app.deviceId), snapshotSegment(app.appId));
  }
}
