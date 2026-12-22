import {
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

interface SessionRefs {
  readonly local: Map<number, GlobalRef>;
  readonly global: Map<GlobalRef, number>;
  readonly flutter: Set<GlobalRef>;
}

const maxId = UiLocateParamsSchema.properties.localId.maximum as number;

export class RefSpace {
  private nextRef = 1;
  private readonly sessions = new Map<object, SessionRefs>();

  public invalidate(owner: object): void {
    this.sessions.delete(owner);
  }

  public requireRef(owner: object, ref: number): GlobalRef {
    this.localId(owner, ref);
    return ref as GlobalRef;
  }

  public localId(owner: object, ref: number): number {
    const session = this.sessions.get(owner);
    const local = session?.global.get(ref as GlobalRef);
    if (local !== undefined) return local;
    if (!session || ref < this.nextRef) {
      throw new RpcProtocolError("STALE_REF", `@${ref} does not belong to this SDK session`, {
        ref: `@${ref}`,
      });
    }
    throw new RpcProtocolError("NOT_FOUND", `Unknown reference @${ref}`, {
      kind: "node",
      ref: `@${ref}`,
    });
  }

  public isFlutter(owner: object, ref: number): boolean {
    return this.sessions.get(owner)?.flutter.has(ref as GlobalRef) ?? false;
  }

  public freeze(owner: object, raw: LocalTree, targetIds: number[]) {
    const session = this.sessions.get(owner);
    const additions = new Map<number, GlobalRef>();
    const flutterAdditions = new Set<GlobalRef>();
    const numbered = new Set<number>();
    const register = (id: number) => {
      if (numbered.has(id) && targetIds.includes(id))
        throw new RpcProtocolError("AMBIGUOUS", "Multiple current nodes match the same reference");
      numbered.add(id);
      return toGlobal(id);
    };
    const first = this.nextRef;
    let next = first;
    if (
      raw.maxLocalId !== undefined &&
      (!Number.isSafeInteger(raw.maxLocalId) || raw.maxLocalId < 0 || raw.maxLocalId > maxId)
    ) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid maxLocalId: ${raw.maxLocalId}`);
    }
    const toGlobal = (localId: number): GlobalRef => {
      if (!Number.isSafeInteger(localId) || localId <= 0 || localId > maxId) {
        throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid local reference: ${localId}`);
      }
      const existing = session?.local.get(localId) ?? additions.get(localId);
      if (existing !== undefined) return existing;
      const ref = next++ as GlobalRef;
      if (!Number.isSafeInteger(next))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Reference exceeds safe integers");
      additions.set(localId, ref);
      return ref;
    };
    const mapNode = (node: RawNode): RawNode => {
      const globalId = register(node.id);
      if (node.flutter !== undefined || node.origin === "flutter") {
        flutterAdditions.add(globalId);
      }
      const out: RawNode = { ...node, id: globalId };
      if (node.visibility?.kind === "blocked") {
        out.visibility = { ...node.visibility, byId: toGlobal(node.visibility.byId) };
      }
      const { touch, occlusion } = node;
      if (touch?.blockerIds) {
        out.touch = { ...touch, blockerIds: touch.blockerIds.map(toGlobal) };
      }
      if (occlusion) {
        out.occlusion = {
          ...occlusion,
          blockers: occlusion.blockers.map((b) => ({ ...b, byId: toGlobal(b.byId) })),
        };
      }
      if (node.children?.length === 0) out.children = [];
      return out;
    };
    const mapPage = (page: PageNode): PageNode => {
      const out: PageNode = { ...page, id: register(page.id) };
      if (page.rootId !== undefined) out.rootId = toGlobal(page.rootId);
      if (page.children?.length === 0) out.children = [];
      return out;
    };
    const tree = {
      ...raw,
      roots: mapTree(raw.roots, mapNode),
      ...(raw.pages ? { pages: mapTree(raw.pages, mapPage) } : {}),
    };
    if (targetIds.some((id) => !numbered.has(id)))
      throw new RpcProtocolError(
        "NOT_HITTABLE",
        "Target could not be confirmed in the current tree",
      );
    const pixels = normalizeTreeToPixels(tree) as FrozenTree;
    return {
      raw: pixels,
      commit: () => {
        if (first !== this.nextRef || session !== this.sessions.get(owner))
          throw new RpcProtocolError("STALE_REF", "Session changed during capture");
        const bindings = session ?? {
          local: new Map<number, GlobalRef>(),
          global: new Map<GlobalRef, number>(),
          flutter: new Set<GlobalRef>(),
        };
        for (const [local, ref] of additions) bindings.local.set(local, ref);
        for (const local of numbered) bindings.global.set(toGlobal(local), local);
        for (const ref of flutterAdditions) bindings.flutter.add(ref);
        this.sessions.set(owner, bindings);
        this.nextRef = next;
      },
    };
  }
}
