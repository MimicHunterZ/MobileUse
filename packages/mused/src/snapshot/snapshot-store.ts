import { mkdir, open, readdir, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import {
  SdkMethod,
  stringifyJson,
  type UiGetTreeParams,
  validateCompleteTree,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { serializeTreeJson } from "../tree/tree-service.ts";
import { type GlobalRef, RefSpace } from "./ref-space.ts";
import { SnapshotIndex, subtree, type TreeSnapshot } from "./snapshot-nodes.ts";

const MAX_SNAPSHOT_FILES = 20;

interface CaptureQuery {
  refs: number[];
  afterInput?: boolean;
}

export class SnapshotStore {
  private readonly refs = new RefSpace();
  private sequence = 0;
  private readonly baselines = new Map<RpcConnection, TreeSnapshot>();
  private captureId?: string;

  constructor(
    private readonly dir: string,
    private readonly activePaths: Set<string>,
  ) {}

  public baseline(connection: RpcConnection) {
    return this.baselines.get(connection);
  }

  public pendingPresentation(connection: RpcConnection, snapshot: TreeSnapshot) {
    this.activePaths.add(snapshot.snapshotPath);
    return (sent: boolean) => {
      const previous = this.baselines.get(connection);
      if (!sent || connection.isClosed || (previous && previous.sequence >= snapshot.sequence)) {
        this.activePaths.delete(snapshot.snapshotPath);
        return;
      }
      if (previous) this.activePaths.delete(previous.snapshotPath);
      this.baselines.set(connection, snapshot);
    };
  }

  public requireRef(connection: RpcConnection, ref: number) {
    return this.refs.requireRef(connection, ref);
  }

  public locateTarget(connection: RpcConnection, ref: number) {
    const localId = this.refs.localId(connection, ref);
    return { localId, isCurrent: () => !connection.isClosed };
  }

  public invalidate(connection: RpcConnection): void {
    const baseline = this.baselines.get(connection);
    if (baseline) this.activePaths.delete(baseline.snapshotPath);
    this.baselines.delete(connection);
    this.refs.invalidate(connection);
  }

  public async readTargets(
    connection: RpcConnection,
    refs: number[],
    signal: AbortSignal,
    timeoutMs: number,
  ) {
    const { raw } = await this.capture(connection, signal, timeoutMs, { refs });
    const index = new SnapshotIndex(raw);
    return {
      screen: raw.screen,
      resolve: (ref: number) => index.resolve(this.refs.requireRef(connection, ref)),
    };
  }

  private async capture(
    connection: RpcConnection,
    signal: AbortSignal,
    timeoutMs: number,
    { refs, afterInput }: CaptureQuery,
  ) {
    signal.throwIfAborted();
    const targetIds = [...new Set(refs.map((ref) => this.refs.localId(connection, ref)))];
    const { requestId, response } = connection.startRequest(
      SdkMethod.UI_GET_TREE,
      {
        includeHidden: true,
        ...(targetIds.length && { targetIds }),
        ...(afterInput && { afterInput }),
      } satisfies UiGetTreeParams,
      { timeoutMs, signal },
    );
    this.captureId = requestId;
    const checkActive = () => {
      signal.throwIfAborted();
      if (connection.isClosed)
        throw new RpcProtocolError(
          targetIds.length ? "STALE_REF" : "DISCONNECTED",
          "App disconnected during capture",
        );
      if (this.captureId !== requestId)
        throw new RpcProtocolError("STALE_REF", "Capture superseded by a newer request");
    };
    const result = await response.catch((error) => {
      if (targetIds.length && connection.isClosed && !signal.aborted) checkActive();
      throw error;
    });
    checkActive();
    const checked = validateCompleteTree(result);
    if (!checked.ok) throw new RpcProtocolError(checked.code, checked.message);
    const frozen = this.refs.freeze(connection, checked.value, targetIds);
    return { requestId, checkActive, ...frozen };
  }

  public async refresh(
    connection: RpcConnection,
    signal: AbortSignal,
    timeoutMs: number,
    query: {
      root?: GlobalRef;
      afterInput?: (snapshot: TreeSnapshot) => void;
      checkForeground?: () => void;
    },
  ) {
    const { root, afterInput, checkForeground } = query;
    const { requestId, checkActive, raw, commit } = await this.capture(
      connection,
      signal,
      timeoutMs,
      {
        refs: root === undefined ? [] : [root],
        afterInput: afterInput !== undefined,
      },
    );
    checkForeground?.();
    const view = root === undefined ? raw : subtree(raw, root);
    const snapshotId = `snap_${String(this.sequence + 1).padStart(2, "0")}`;
    const capturedAt = Date.now();
    const snapshotPath = resolve(this.dir, `tree-${capturedAt}-${requestId}.json`);
    const snapshot = { sequence: this.sequence + 1, snapshotId, snapshotPath, raw, view };
    const data = { capturedAt, ...serializeTreeJson(snapshotId, raw, { full: true }) };
    const bytes = stringifyJson(data, false);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    checkActive();
    const file = await open(snapshotPath, "wx", 0o600);
    try {
      try {
        await file.writeFile(bytes, { signal });
      } finally {
        await file.close();
      }
      checkActive();
      checkForeground?.();
      afterInput?.(snapshot);
      commit();
    } catch (error) {
      await unlink(snapshotPath).catch(() => {});
      throw error;
    }
    this.sequence = snapshot.sequence;
    void this.pruneSnapshots().catch(() => {});
    return snapshot;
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
