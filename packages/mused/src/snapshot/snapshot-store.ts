import { randomUUID } from "node:crypto";
import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { isUiGetTreeResult, stringifyJson } from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { serializeTreeJson } from "../tree/tree-service.ts";
import { normalizeTreeToPixels } from "../tree/tree-units.ts";
import { RefSpace } from "./ref-space.ts";
import { SnapshotIndex, subtree, type TreeSnapshot } from "./snapshot-nodes.ts";

const MAX_SNAPSHOT_FILES = 20;

export class SnapshotStore {
  private readonly refs = new RefSpace();
  private sequence = 0;
  private snapshot?: TreeSnapshot;
  private index?: SnapshotIndex;
  private captureId?: string;

  constructor(
    private readonly dir: string,
    private readonly activePaths: Set<string>,
  ) {}

  public current(connection: RpcConnection): TreeSnapshot | undefined {
    if (this.refs.hasSnapshot(connection)) return this.snapshot;
  }

  private requireSnapshot(connection: RpcConnection, ref: number): TreeSnapshot {
    const snapshot = this.current(connection);
    if (!snapshot || connection.isClosed) {
      throw new RpcProtocolError("STALE_REF", "No current snapshot; run tree");
    }
    this.refs.toLocal(connection, ref);
    return snapshot;
  }

  public resolve(connection: RpcConnection, ref: number): TreeSnapshot {
    const snapshot = this.requireSnapshot(connection, ref);
    return { ...snapshot, raw: subtree(snapshot.raw, ref) };
  }

  public resolveNode(connection: RpcConnection, ref: number) {
    const snapshot = this.requireSnapshot(connection, ref);
    this.index ??= new SnapshotIndex(snapshot.raw);
    return {
      node: this.index.resolve(ref),
      snapshotId: snapshot.snapshotId,
      screen: snapshot.raw.screen,
      isCurrent: () => !connection.isClosed && this.current(connection) === snapshot,
    };
  }

  public invalidate(connection: RpcConnection): void {
    if (this.refs.hasSnapshot(connection)) this.clear();
  }

  private clear(): void {
    if (this.snapshot) this.activePaths.delete(this.snapshot.snapshotPath);
    this.snapshot = undefined;
    this.index = undefined;
    this.captureId = undefined;
    this.refs.invalidate();
  }

  public async refresh(
    connection: RpcConnection,
    signal: AbortSignal,
    capture: (requestId: string, onSent: () => void) => Promise<unknown>,
  ): Promise<TreeSnapshot> {
    signal.throwIfAborted();
    const requestId = randomUUID();
    try {
      const result = await capture(requestId, () => {
        this.clear();
        this.refs.begin(connection);
        this.captureId = requestId;
      });
      this.checkActive(connection, signal, requestId);
      if (!isUiGetTreeResult(result))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK tree");
      if (result.truncated)
        throw new RpcProtocolError("TIMEOUT", "SDK returned an incomplete tree");

      const raw = normalizeTreeToPixels(this.refs.globalize(result));
      const snapshotId = `snap_${String(this.sequence + 1).padStart(2, "0")}`;
      const capturedAt = Date.now();
      const snapshotPath = resolve(this.dir, `tree-${capturedAt}-${requestId}.json`);
      const data = { capturedAt, ...serializeTreeJson(snapshotId, raw, { full: true }) };
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      await writeFile(snapshotPath, stringifyJson(data, false), {
        flag: "wx",
        mode: 0o600,
        signal,
      });
      this.checkActive(connection, signal, requestId);
      this.sequence++;
      this.snapshot = { snapshotId, snapshotPath, raw };
      this.activePaths.add(snapshotPath);
      void this.pruneSnapshots().catch(() => {});
      return this.snapshot;
    } catch (err) {
      if (this.captureId === requestId) this.invalidate(connection);
      throw err;
    }
  }

  private checkActive(connection: RpcConnection, signal: AbortSignal, requestId: string): void {
    signal.throwIfAborted();
    if (connection.isClosed || !this.refs.hasSnapshot(connection))
      throw new RpcProtocolError("DISCONNECTED", "App disconnected during capture");
    if (this.captureId !== requestId)
      throw new RpcProtocolError("STALE_REF", "Capture superseded by a newer request");
  }

  private async pruneSnapshots(): Promise<void> {
    const files = (await readdir(this.dir))
      .filter((name) => /^tree-\d{13}-[a-f0-9-]{36}\.json$/.test(name))
      .sort()
      .reverse();
    for (const name of files.slice(MAX_SNAPSHOT_FILES)) {
      const path = resolve(this.dir, name);
      if (!this.activePaths.has(path)) await unlink(path).catch(() => {});
    }
  }
}
