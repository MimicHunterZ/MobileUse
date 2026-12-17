import type {
  HitPath,
  Platform,
  RawNode,
  TouchWindow,
  UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp, Registry } from "./registry.ts";
import type {
  ResolvedTarget,
  TargetGeometry,
  TargetResolver,
  TouchShape,
} from "./target-resolver.ts";
import type { TreeSnapshot } from "./tree-service.ts";
import { isNativeIosNode } from "./tree-units.ts";
import { walkTree } from "./tree-walk.ts";

export class SnapshotResolver implements TargetResolver {
  private readonly indexes = new WeakMap<TreeSnapshot, SnapshotIndex>();

  constructor(private readonly registry: Registry) {}

  public async resolve(
    app: ConnectedApp,
    ref: number,
    signal: AbortSignal,
  ): Promise<ResolvedTarget> {
    signal.throwIfAborted();
    const { connection } = app;
    const store = this.registry.snapshotStore(app);
    const snapshot = store.requireSnapshot(connection, ref);
    let index = this.indexes.get(snapshot);
    if (!index) {
      index = new SnapshotIndex(snapshot.raw);
      this.indexes.set(snapshot, index);
    }
    return {
      snapshotId: snapshot.snapshotId,
      screen: snapshot.raw.screen,
      geometry: index.resolve(ref, app.hello.sdk.platform),
      isCurrent: () => !connection.isClosed && store.current(connection) === snapshot,
    };
  }
}

type Entry = { node: RawNode; root: RawNode; parent?: RawNode };

const DEFAULT_WINDOW: TouchWindow = { displayId: 0, touchable: true };

function touchWindow(root: RawNode): TouchWindow {
  return root.ext?.window ?? DEFAULT_WINDOW;
}

export class SnapshotIndex {
  private readonly index = new Map<number, Entry | "page" | "duplicate">();

  constructor(tree: UiGetTreeResult) {
    for (const root of tree.roots) {
      for (const { node, parent } of walkTree([root])) {
        this.index.set(node.id, this.index.has(node.id) ? "duplicate" : { node, root, parent });
      }
    }
    for (const { node } of walkTree(tree.pages ?? [])) {
      this.index.set(node.id, this.index.has(node.id) ? "duplicate" : "page");
    }
  }

  private lookup(id: number): Entry {
    const entry = this.index.get(id);
    if (
      !entry ||
      typeof entry === "string" ||
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      !Number.isSafeInteger(entry.root.id) ||
      entry.root.id <= 0 ||
      this.index.get(entry.root.id) === "duplicate"
    ) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Missing or ambiguous node or root for @${id}`,
      );
    }
    return entry;
  }

  private shape(entry: Entry): TouchShape {
    const { node } = entry;
    const paths: HitPath[] = [];
    if (node.ext?.hitPath) paths.push(node.ext.hitPath);
    for (let parent = entry.parent; parent; parent = this.lookup(parent.id).parent) {
      if (parent.ext?.touch?.clipsChildren) {
        if (!parent.ext.hitPath)
          throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing ancestor clipping path");
        paths.push(parent.ext.hitPath);
      }
    }
    return { bounds: node.bounds, clip: node.ext?.touch?.clip, paths };
  }

  public resolve(ref: number, platform: Platform): TargetGeometry {
    if (this.index.get(ref) === "page") {
      throw new RpcProtocolError("INVALID_ARGS", `@${ref} is a page`);
    }
    const entry = this.lookup(ref);
    const { node, root } = entry;
    if (platform === "ios" && !isNativeIosNode(node)) {
      throw new RpcProtocolError("UNSUPPORTED", "Unsupported simulator node origin");
    }
    const rootWindow = touchWindow(root);
    const ids = new Set(node.ext?.touch?.blockerIds);
    const avoid: TouchShape[] = [];
    const evidence = node.ext?.occlusion;
    const useRemaining =
      platform === "ios" &&
      evidence?.coverage === "partial" &&
      evidence.blockers.every(
        (b) => b.source === "windowHitTest" && this.lookup(b.byId).root === root,
      );
    const visibility = node.visibility;
    if (
      visibility?.kind === "blocked" &&
      !evidence?.blockers.some((b) => b.byId === visibility.byId)
    )
      ids.add(visibility.byId);
    for (const { byId, cells } of evidence?.blockers ?? []) {
      if (byId === ref) throw new RpcProtocolError("PROTOCOL_MISMATCH", `@${ref} blocks itself`);
      const blocker = this.lookup(byId);
      if (useRemaining || blocker.root !== root) continue;
      if (platform === "ios" && cells) {
        const shape = this.shape(blocker);
        for (const bounds of cells) avoid.push({ ...shape, bounds });
      } else ids.add(byId);
    }
    for (const { node: child } of walkTree(node.children ?? [])) {
      if (
        child.actions.length &&
        child.ext?.allowsHitTesting !== false &&
        child.visibility?.kind !== "offscreen" &&
        child.visibility?.kind !== "hidden"
      ) {
        ids.add(child.id);
      }
    }
    for (const id of ids) {
      if (id === ref) throw new RpcProtocolError("PROTOCOL_MISMATCH", `@${ref} blocks itself`);
      const blocker = this.lookup(id);
      // TODO(#58): 跨窗口遮挡暂不参与选点。
      if (blocker.root === root) avoid.push(this.shape(blocker));
    }
    if (node.visibility?.kind === "offscreen") {
      throw new RpcProtocolError("OFFSCREEN", "Target outside captured viewport");
    }
    if (
      node.visibility?.kind === "hidden" ||
      rootWindow.displayId !== 0 ||
      (node.ext?.geometry === "shared" && !(node.origin === "swiftui" && node.ext.touch?.clip)) ||
      (node.origin === "swiftui" && (!node.ext?.geometry || node.ext.geometry === "none")) ||
      node.ext?.geometry === "unavailable" ||
      (node.ext?.occlusion?.coverage === "path" && platform !== "ios")
    ) {
      throw new RpcProtocolError(
        "UNSUPPORTED",
        "No reliable target geometry on the default display",
      );
    }
    return {
      shape: this.shape(entry),
      window: root.bounds,
      touchable: rootWindow.touchable,
      avoid,
      ...(useRemaining ? { remaining: evidence.remaining } : {}),
    };
  }
}
