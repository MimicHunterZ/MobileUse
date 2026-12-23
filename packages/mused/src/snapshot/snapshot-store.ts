import { type FileHandle, mkdir, open, readdir, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import {
  SdkMethod,
  stringifyJson,
  type UiGetTreeParams,
  validateCompleteTree,
} from "@mimichunterz/mobileuse-protocol";
import {
  type RpcConnection,
  RpcProtocolError,
  type RpcReplyOptions,
} from "@mimichunterz/mobileuse-rpc";
import { serializeTreeJson } from "../tree/tree-service.ts";
import { type GlobalRef, RefSpace } from "./ref-space.ts";
import { SnapshotIndex, subtree, type TreeSnapshot } from "./snapshot-nodes.ts";

const MAX_SNAPSHOT_FILES = 20;

interface CaptureQuery {
  refs: number[];
  afterInput?: boolean;
}

export type SnapshotRead = { kind: "tree"; root?: GlobalRef } | { kind: "find" };

type RefreshQuery = (
  | SnapshotRead
  | { kind: "afterInput"; observe(snapshot: TreeSnapshot): void }
) & {
  reply: RpcReplyOptions;
  checkForeground?: () => void;
};

export class SnapshotStore {
  private readonly refs = new RefSpace();
  private sequence = 0;
  private readonly baselines = new Map<RpcConnection, TreeSnapshot>();
  private readonly pendingPaths = new Set<string>();
  private readonly dir: string;
  private captureId?: string;

  constructor(dir: string) {
    this.dir = dir;
  }

  public baseline(connection: RpcConnection) {
    return this.baselines.get(connection);
  }

  private onReplyFinished(
    connection: RpcConnection,
    path: string,
    candidate: TreeSnapshot | undefined,
  ) {
    return (sent: boolean) => {
      this.pendingPaths.delete(path);
      if (!sent || !candidate || connection.isClosed) return;
      const previous = this.baselines.get(connection);
      if (previous && previous.sequence >= candidate.sequence) return;
      this.baselines.set(connection, candidate);
    };
  }

  public requireRef(connection: RpcConnection, ref: number) {
    return this.refs.requireRef(connection, ref);
  }

  public locateTarget(connection: RpcConnection, ref: number) {
    const localId = this.refs.localId(connection, ref);
    const isFlutter = this.refs.isFlutter(connection, ref);
    return { localId, isFlutter, isCurrent: () => !connection.isClosed };
  }

  public invalidate(connection: RpcConnection): void {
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
    query: RefreshQuery,
  ) {
    const { reply, checkForeground } = query;
    const root = query.kind === "tree" ? query.root : undefined;
    const { requestId, checkActive, raw, commit } = await this.capture(
      connection,
      signal,
      timeoutMs,
      {
        refs: root === undefined ? [] : [root],
        afterInput: query.kind === "afterInput",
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
    this.pendingPaths.add(snapshotPath);
    let file: FileHandle | undefined;
    try {
      file = await open(snapshotPath, "wx", 0o600);
      try {
        await file.writeFile(bytes, { signal });
      } finally {
        await file.close();
      }
      checkActive();
      checkForeground?.();
      if (query.kind === "afterInput") query.observe(snapshot);
      commit();
    } catch (error) {
      this.pendingPaths.delete(snapshotPath);
      if (file) await unlink(snapshotPath).catch(() => {});
      throw error;
    }
    const isGlobal = query.kind === "afterInput" || (query.kind === "tree" && root === undefined);
    reply.onFinish = this.onReplyFinished(
      connection,
      snapshotPath,
      isGlobal ? snapshot : undefined,
    );
    this.sequence = snapshot.sequence;
    void this.pruneSnapshots().catch(() => {});
    return snapshot;
  }

  private async pruneSnapshots(): Promise<void> {
    const files = (await readdir(this.dir))
      .filter((name) => /^tree-\d{13}-[a-f0-9-]{36}\.json$/.test(name))
      .sort()
      .reverse();
    const protectedPaths = new Set(this.pendingPaths);
    for (const baseline of this.baselines.values()) protectedPaths.add(baseline.snapshotPath);
    for (const name of files.slice(MAX_SNAPSHOT_FILES)) {
      const path = resolve(this.dir, name);
      if (!protectedPaths.has(path)) await unlink(path).catch(() => {});
    }
  }
}
