import { mkdir, readdir, unlink, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  SdkMethod,
  stringifyJson,
  type UiGetTreeParams,
  validateCompleteTree,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { serializeTreeJson } from "../tree/tree-service.ts";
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

  private requireSnapshot(connection: RpcConnection, ref: number) {
    const snapshot = this.current(connection);
    if (!snapshot || connection.isClosed) {
      throw new RpcProtocolError("STALE_REF", "No current snapshot; run tree");
    }
    return { snapshot, id: this.refs.requireRef(connection, ref) };
  }

  public resolve(connection: RpcConnection, ref: number) {
    const { snapshot, id } = this.requireSnapshot(connection, ref);
    return { ...snapshot, raw: subtree(snapshot.raw, id) };
  }

  public resolveNode(connection: RpcConnection, ref: number) {
    const { snapshot, id } = this.requireSnapshot(connection, ref);
    this.index ??= new SnapshotIndex(snapshot.raw);
    return {
      node: this.index.resolve(id),
      snapshotId: snapshot.snapshotId,
      screen: snapshot.raw.screen,
      isCurrent: () => !connection.isClosed && this.current(connection) === snapshot,
    };
  }

  public locateTarget(connection: RpcConnection, ref: number) {
    const { snapshot } = this.requireSnapshot(connection, ref);
    const generation = snapshot.raw.generation;
    if (!generation)
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing SDK snapshot generation");
    return {
      localId: this.refs.localId(connection, ref),
      generation,
      snapshotId: snapshot.snapshotId,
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
    timeoutMs: number,
  ): Promise<TreeSnapshot> {
    signal.throwIfAborted();
    const { requestId, response } = connection.startRequest(
      SdkMethod.UI_GET_TREE,
      { includeHidden: true } satisfies UiGetTreeParams,
      { timeoutMs, signal },
    );
    this.clear();
    this.refs.begin(connection);
    this.captureId = requestId;
    try {
      const result = await response;
      this.checkActive(connection, signal, requestId);
      const checked = validateCompleteTree(result);
      if (!checked.ok) throw new RpcProtocolError(checked.code, checked.message);

      const raw = this.refs.freeze(checked.value);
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
