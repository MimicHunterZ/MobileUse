import {
  type EvalRuntime,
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
  readonly global: Map<GlobalRef, { localId: number; runtime: EvalRuntime }>;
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
    const binding = session?.global.get(ref as GlobalRef);
    if (binding) return binding.localId;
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
    return this.sessions.get(owner)?.global.get(ref as GlobalRef)?.runtime === "flutter";
  }

  public freeze(owner: object, raw: LocalTree, targetIds: number[]) {
    const session = this.sessions.get(owner);
    // A blocker or page root can reserve a ref without appearing as a target.
    const pending = new Map<number, { ref: GlobalRef; runtime?: EvalRuntime }>();
    const first = this.nextRef;
    let next = first;
    if (
      raw.maxLocalId !== undefined &&
      (!Number.isSafeInteger(raw.maxLocalId) || raw.maxLocalId < 0 || raw.maxLocalId > maxId)
    ) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid maxLocalId: ${raw.maxLocalId}`);
    }
    const toGlobal = (localId: number, runtime?: EvalRuntime): GlobalRef => {
      if (!Number.isSafeInteger(localId) || localId <= 0 || localId > maxId) {
        throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid local reference: ${localId}`);
      }
      let entry = pending.get(localId);
      if (!entry) {
        const ref = session?.local.get(localId) ?? (next++ as GlobalRef);
        if (!Number.isSafeInteger(next))
          throw new RpcProtocolError("PROTOCOL_MISMATCH", "Reference exceeds safe integers");
        entry = { ref };
        pending.set(localId, entry);
      }
      if (runtime) {
        if (entry.runtime && targetIds.includes(localId))
          throw new RpcProtocolError(
            "AMBIGUOUS",
            "Multiple current nodes match the same reference",
          );
        if (entry.runtime !== "flutter") entry.runtime = runtime;
      }
      return entry.ref;
    };
    const assignRefs = (node: RawNode) => {
      const flutter = node.flutter !== undefined || node.origin === "flutter";
      node.id = toGlobal(node.id, flutter ? "flutter" : "native");
      if (node.visibility?.kind === "blocked") {
        node.visibility = { ...node.visibility, byId: toGlobal(node.visibility.byId) };
      }
      const { touch, occlusion } = node;
      if (touch?.blockerIds) {
        node.touch = { ...touch, blockerIds: touch.blockerIds.map((id) => toGlobal(id)) };
      }
      if (occlusion) {
        node.occlusion = {
          ...occlusion,
          blockers: occlusion.blockers.map((b) => ({ ...b, byId: toGlobal(b.byId) })),
        };
      }
      if (node.children?.length === 0) node.children = [];
    };
    const mapPage = (page: PageNode): PageNode => {
      const out: PageNode = { ...page, id: toGlobal(page.id, "native") };
      if (page.rootId !== undefined) out.rootId = toGlobal(page.rootId);
      if (page.children?.length === 0) out.children = [];
      return out;
    };
    const tree = {
      ...normalizeTreeToPixels(raw, assignRefs),
      ...(raw.pages ? { pages: mapTree(raw.pages, mapPage) } : {}),
    };
    if (targetIds.some((id) => !pending.get(id)?.runtime))
      throw new RpcProtocolError(
        "NOT_HITTABLE",
        "Target could not be confirmed in the current tree",
      );
    return {
      raw: tree as FrozenTree,
      commit: () => {
        if (first !== this.nextRef || session !== this.sessions.get(owner))
          throw new RpcProtocolError("STALE_REF", "Session changed during capture");
        const bindings: SessionRefs = session ?? { local: new Map(), global: new Map() };
        for (const [localId, { ref, runtime }] of pending) {
          if (ref >= first) bindings.local.set(localId, ref);
          if (!runtime) continue;
          // A later read without Flutter metadata cannot revoke earlier evidence.
          const current = bindings.global.get(ref);
          if (!current) bindings.global.set(ref, { localId, runtime });
          else if (runtime === "flutter") current.runtime = runtime;
        }
        this.sessions.set(owner, bindings);
        this.nextRef = next;
      },
    };
  }
}
