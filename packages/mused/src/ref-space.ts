import {
  checkSchema,
  type GestureBinding,
  GestureBindingSchema,
  type HitPath,
  HitPathSchema,
  type Occlusion,
  OcclusionSchema,
  type PageNode,
  type RawNode,
  type UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

interface SnapshotRange {
  /** Connection that produced the snapshot; a reconnect (e.g. App restart) invalidates it. */
  owner: object;
  /** Global ref of the snapshot's local id 1. */
  base: number;
  /** Highest local id seen in this snapshot so far. */
  maxLocal: number;
  ids: Set<number>;
}

/**
 * Maps the SDK's snapshot-local node ids to global `@ref` numbers that keep increasing per App
 * and are never reused, so a ref from an older snapshot is detected (`STALE_REF`) instead of
 * silently resolving to a different node in the newer one.
 */
export class RefSpace {
  private nextRef = 1;
  private current?: SnapshotRange;

  /** Starts a new snapshot whose local id 1 maps to the next unused global ref. */
  public begin(owner: object): void {
    this.current = { owner, base: this.nextRef, maxLocal: 0, ids: new Set() };
  }

  /** Drops the current snapshot; every ref becomes `STALE_REF` until the next `begin`. */
  public invalidate(): void {
    this.current = undefined;
  }

  public hasSnapshot(owner: object): boolean {
    return this.current?.owner === owner;
  }

  /** Converts a CLI `@ref` into the SDK's local id, rejecting refs outside the current snapshot. */
  public toLocal(owner: object, ref: number): number {
    const snap = this.current;
    if (!snap || snap.owner !== owner) {
      throw new RpcProtocolError("STALE_REF", `@${ref} is stale: no current snapshot; run tree`, {
        ref: `@${ref}`,
      });
    }
    if (ref < snap.base) {
      throw new RpcProtocolError(
        "STALE_REF",
        `@${ref} belongs to an older snapshot (current starts at @${snap.base}); run tree`,
        { ref: `@${ref}` },
      );
    }
    if (!snap.ids.has(ref)) {
      throw new RpcProtocolError("NOT_FOUND", `@${ref} does not exist in the current snapshot`, {
        kind: "node",
        ref: `@${ref}`,
      });
    }
    return ref - snap.base + 1;
  }

  /** Returns a copy of `raw` with every node id and blocker id rewritten to global refs. */
  public globalize(raw: UiGetTreeResult): UiGetTreeResult {
    const snap = this.current;
    if (!snap) throw new Error("RefSpace.globalize called without a snapshot");
    if (snap.ids.size) throw new Error("Snapshot already frozen");
    snap.maxLocal = raw.maxLocalId ?? 0;
    this.nextRef = snap.base + snap.maxLocal;
    const toGlobal = (localId: number): number => {
      if (localId > snap.maxLocal) {
        snap.maxLocal = localId;
        this.nextRef = snap.base + snap.maxLocal;
      }
      return snap.base + localId - 1;
    };
    const mapNode = (node: RawNode): RawNode => {
      const out: RawNode = { ...node, id: toGlobal(node.id) };
      snap.ids.add(out.id);
      if (node.visibility?.kind === "blocked") {
        out.visibility = { ...node.visibility, byId: toGlobal(node.visibility.byId) };
      }
      if (raw.screen.unit === "pt" && node.ext) {
        const { hitPath, gesture } = node.ext;
        if (hitPath !== undefined && !checkSchema<HitPath>(HitPathSchema, hitPath)) {
          throw new RpcProtocolError("INTERNAL", "Invalid hit path");
        }
        if (gesture !== undefined && !checkSchema<GestureBinding>(GestureBindingSchema, gesture)) {
          throw new RpcProtocolError("INTERNAL", "Invalid gesture declaration");
        }
      }
      const coverage = node.ext?.occlusion;
      if (raw.screen.unit === "pt" && coverage !== undefined) {
        if (!checkSchema<Occlusion>(OcclusionSchema, coverage)) {
          throw new RpcProtocolError("INTERNAL", "Invalid occlusion evidence");
        }
        out.ext = {
          ...node.ext,
          occlusion: {
            ...coverage,
            blockers: coverage.blockers.map((b) => ({ ...b, byId: toGlobal(b.byId) })),
          },
        };
      }
      if (node.children) out.children = node.children.map(mapNode);
      return out;
    };
    const mapPage = (page: PageNode): PageNode => {
      const out: PageNode = { ...page, id: toGlobal(page.id) };
      snap.ids.add(out.id);
      if (page.rootId !== undefined) out.rootId = toGlobal(page.rootId);
      if (page.children) out.children = page.children.map(mapPage);
      return out;
    };
    return {
      ...raw,
      roots: raw.roots.map(mapNode),
      ...(raw.pages ? { pages: raw.pages.map(mapPage) } : {}),
    };
  }
}
