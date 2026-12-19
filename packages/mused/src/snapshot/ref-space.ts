import {
  checkSchema,
  type PageNode,
  type RawNode,
  type UiGetTreeResult,
  UiLocateParamsSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { normalizeTreeToPixels, type PixelTree } from "../tree/tree-units.ts";
import { mapTree } from "../tree/tree-walk.ts";

declare const globalRefs: unique symbol;
type LocalTree = UiGetTreeResult & { readonly [globalRefs]?: never };
export type FrozenTree = PixelTree & { readonly [globalRefs]: true };
export type GlobalRef = number & { readonly [globalRefs]: true };

interface SnapshotRange {
  /** Connection that produced the snapshot; a reconnect (e.g. App restart) invalidates it. */
  owner: object;
  /** Global ref of the snapshot's local id 1. */
  base: number;
  ids?: Set<number>;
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
    this.current = { owner, base: this.nextRef };
  }

  /** Drops the current snapshot; every ref becomes `STALE_REF` until the next `begin`. */
  public invalidate(): void {
    this.current = undefined;
  }

  public hasSnapshot(owner: object): boolean {
    return this.current?.owner === owner;
  }

  private requireRange(owner: object, ref: number): SnapshotRange {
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
    if (!snap.ids?.has(ref)) {
      throw new RpcProtocolError("NOT_FOUND", `@${ref} does not exist in the current snapshot`, {
        kind: "node",
        ref: `@${ref}`,
      });
    }
    return snap;
  }

  public requireRef(owner: object, ref: number): GlobalRef {
    this.requireRange(owner, ref);
    return ref as GlobalRef;
  }

  public localId(owner: object, ref: number): number {
    const id = ref - this.requireRange(owner, ref).base + 1;
    if (!checkSchema(UiLocateParamsSchema.properties.localId, id))
      throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid SDK locate ID: ${id}`);
    return id;
  }

  public freeze(raw: LocalTree): FrozenTree {
    const snap = this.current;
    if (!snap) throw new Error("RefSpace.freeze called without a snapshot");
    if (snap.ids) throw new Error("Snapshot already frozen");
    const ids = new Set<number>();
    let maxLocal = raw.maxLocalId ?? 0;
    if (!Number.isSafeInteger(maxLocal) || maxLocal < 0) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid maxLocalId: ${maxLocal}`);
    }
    const toGlobal = (localId: number): number => {
      if (!Number.isSafeInteger(localId) || localId <= 0) {
        throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid local reference: ${localId}`);
      }
      maxLocal = Math.max(maxLocal, localId);
      return snap.base + (localId - 1);
    };
    const mapNode = (node: RawNode): RawNode => {
      const out: RawNode = { ...node, id: toGlobal(node.id) };
      ids.add(out.id);
      if (node.visibility?.kind === "blocked") {
        out.visibility = { ...node.visibility, byId: toGlobal(node.visibility.byId) };
      }
      const { touch, occlusion } = node.ext ?? {};
      if (touch?.blockerIds) {
        out.ext = {
          ...node.ext,
          touch: { ...touch, blockerIds: touch.blockerIds.map(toGlobal) },
        };
      }
      if (occlusion) {
        out.ext = {
          ...out.ext,
          occlusion: {
            ...occlusion,
            blockers: occlusion.blockers.map((b) => ({ ...b, byId: toGlobal(b.byId) })),
          },
        };
      }
      if (node.children?.length === 0) out.children = [];
      return out;
    };
    const mapPage = (page: PageNode): PageNode => {
      const out: PageNode = { ...page, id: toGlobal(page.id) };
      ids.add(out.id);
      if (page.rootId !== undefined) out.rootId = toGlobal(page.rootId);
      if (page.children?.length === 0) out.children = [];
      return out;
    };
    const tree = {
      ...raw,
      roots: mapTree(raw.roots, mapNode),
      ...(raw.pages ? { pages: mapTree(raw.pages, mapPage) } : {}),
    };
    const nextRef = snap.base + maxLocal;
    if (!Number.isSafeInteger(nextRef)) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        "Snapshot reference range exceeds safe integers",
      );
    }
    const pixels = normalizeTreeToPixels(tree);
    snap.ids = ids;
    this.nextRef = nextRef;
    return pixels as FrozenTree;
  }
}
