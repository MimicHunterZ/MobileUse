import type { HitPath, RawNode, TouchWindow } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";
import type { ResolvedNode, SnapshotEntry } from "../snapshot/snapshot-nodes.ts";
import type { SnapshotStores } from "../snapshot/snapshot-stores.ts";
import { walkTree } from "../tree/tree-walk.ts";
import type {
  ResolvedTargets,
  TargetGeometry,
  TargetRefs,
  TargetResolver,
  TouchShape,
} from "./target-resolver.ts";

export class LiveResolver implements TargetResolver {
  private readonly snapshots: Pick<SnapshotStores, "snapshotStore">;

  constructor(snapshots: Pick<SnapshotStores, "snapshotStore">) {
    this.snapshots = snapshots;
  }

  public async resolve(
    app: ConnectedApp,
    { ref, endRef }: TargetRefs,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<ResolvedTargets> {
    const ids = [ref, endRef].filter((id) => id !== undefined);
    const live = await this.snapshots
      .snapshotStore(app)
      .readTargets(app.connection, ids, signal, timeoutMs);
    return {
      screen: live.screen,
      ...(ref !== undefined && { start: targetGeometry(live.resolve(ref)) }),
      ...(endRef !== undefined && { end: targetGeometry(live.resolve(endRef)) }),
    };
  }
}

const DEFAULT_WINDOW: TouchWindow = { displayId: 0, touchable: true };

function touchWindow(root: RawNode): TouchWindow {
  return root.window ?? DEFAULT_WINDOW;
}

export function targetGeometry({ entry, related }: ResolvedNode): TargetGeometry {
  function shape(source: SnapshotEntry): TouchShape {
    const { node } = source;
    const paths: HitPath[] = [];
    if (node.hitPath) paths.push(node.hitPath);
    for (let parent = source.parent; parent; parent = related(parent.id).parent) {
      if (parent.touch?.clipsChildren) {
        if (!parent.hitPath)
          throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing ancestor clipping path");
        paths.push(parent.hitPath);
      }
    }
    const clip = node.touch?.clip;
    return { bounds: node.bounds, ...(clip && { clip }), paths };
  }

  const { node, root } = entry;
  const ref = node.id;
  const rootWindow = touchWindow(root);
  const ids = new Set(node.touch?.blockerIds);
  const avoid: TouchShape[] = [];
  const evidence = node.occlusion;
  const useRemaining =
    evidence?.coverage === "partial" &&
    evidence.blockers.every((b) => b.source === "windowHitTest" && related(b.byId).root === root);
  const visibility = node.visibility;
  if (visibility?.kind === "blocked" && !evidence?.blockers.some((b) => b.byId === visibility.byId))
    ids.add(visibility.byId);
  for (const { byId, cells } of evidence?.blockers ?? []) {
    if (byId === ref) throw new RpcProtocolError("PROTOCOL_MISMATCH", `@${ref} blocks itself`);
    const blocker = related(byId);
    if (useRemaining || blocker.root !== root) continue;
    if (cells) {
      const blockerShape = shape(blocker);
      for (const bounds of cells) avoid.push({ ...blockerShape, bounds });
    } else ids.add(byId);
  }
  for (const { node: child } of walkTree(node.children ?? [])) {
    if (
      child.actions.length &&
      child.ios?.allowsHitTesting !== false &&
      child.visibility?.kind !== "offscreen" &&
      child.visibility?.kind !== "hidden"
    ) {
      ids.add(child.id);
    }
  }
  for (const id of ids) {
    if (id === ref) throw new RpcProtocolError("PROTOCOL_MISMATCH", `@${ref} blocks itself`);
    const blocker = related(id);
    // TODO(#58): 跨窗口遮挡暂不参与选点。
    if (blocker.root === root) avoid.push(shape(blocker));
  }
  if (node.visibility?.kind === "offscreen") {
    throw new RpcProtocolError("OFFSCREEN", "Target outside captured viewport");
  }
  if (
    node.visibility?.kind === "hidden" ||
    rootWindow.displayId !== 0 ||
    (node.ios?.geometry === "shared" && !node.touch?.clip) ||
    node.ios?.geometry === "none" ||
    node.ios?.geometry === "unavailable"
  ) {
    throw new RpcProtocolError("UNSUPPORTED", "No reliable target geometry on the default display");
  }
  return {
    shape: shape(entry),
    window: root.bounds,
    touchable: rootWindow.touchable,
    avoid,
    ...(useRemaining ? { remaining: evidence.remaining } : {}),
  };
}
