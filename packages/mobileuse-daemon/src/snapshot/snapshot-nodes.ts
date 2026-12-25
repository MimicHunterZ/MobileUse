import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { PixelTree } from "../tree/tree-units.ts";
import { walkTree } from "../tree/tree-walk.ts";
import type { FrozenTree, GlobalRef } from "./ref-space.ts";

export interface TreeSnapshot {
  sequence: number;
  snapshotId: string;
  snapshotPath: string;
  raw: FrozenTree;
}

function lookup<T extends { id: number; children?: T[] }>(nodes: T[], id: number): T | undefined {
  let found: T | undefined;
  for (const { node } of walkTree(nodes)) {
    if (node.id !== id) continue;
    if (found) throw new RpcProtocolError("AMBIGUOUS", `Multiple nodes match @${id}`);
    found = node;
  }
  return found;
}

export function subtree(raw: FrozenTree, ref: GlobalRef): PixelTree {
  const page = raw.pages && lookup(raw.pages, ref);
  const id = page ? page.rootId : ref;
  if (page && id !== undefined && raw.pages && lookup(raw.pages, id))
    throw new RpcProtocolError("AMBIGUOUS", `Page root @${id} is also a page reference`);
  const root = id !== undefined && lookup(raw.roots, id);
  if (!root)
    throw new RpcProtocolError("NOT_FOUND", `No node for @${ref}`, {
      kind: "node",
      ref: `@${ref}`,
    });
  return { ...raw, roots: [root] };
}

export interface SnapshotEntry {
  node: RawNode;
  root: RawNode;
  parent: RawNode | undefined;
}

export interface ResolvedNode {
  entry: SnapshotEntry;
  related(id: number): SnapshotEntry;
}

export class SnapshotIndex {
  private readonly index = new Map<number, SnapshotEntry | "page" | "duplicate">();

  constructor(tree: FrozenTree) {
    for (const root of tree.roots) {
      for (const { node, parent } of walkTree([root])) {
        this.index.set(node.id, this.index.has(node.id) ? "duplicate" : { node, root, parent });
      }
    }
    for (const { node } of walkTree(tree.pages ?? [])) {
      this.index.set(node.id, this.index.has(node.id) ? "duplicate" : "page");
    }
  }

  public resolve(ref: GlobalRef): ResolvedNode {
    if (this.index.get(ref) === "page") {
      throw new RpcProtocolError("INVALID_ARGS", `@${ref} is a page`);
    }
    return { entry: this.lookup(ref), related: this.lookup };
  }

  private readonly lookup = (id: number): SnapshotEntry => {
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
  };
}
