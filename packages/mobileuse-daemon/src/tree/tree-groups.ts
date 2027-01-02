import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import type { DisplayNode, TreeCounters } from "./tree-compression.ts";
import { visitTree } from "./tree-walk.ts";

interface Candidate {
  node: RawNode;
  outer: RawNode;
  counters: TreeCounters;
  outerCounters: TreeCounters;
  children: Branch[];
  leaves: number;
  grouped: boolean;
}

export type Branch = DisplayNode | Candidate;

function signature({ node, children }: Candidate): string {
  const frontier: unknown[] = [];
  // Matching uses the original kept descendants, even under a restored inner group.
  visitTree(children, frontier, (branch, into) => {
    if ("leaves" in branch) return into;
    const { origin, role, actions, text, value, label, hint, state } = branch.node;
    into.push([
      origin,
      role,
      actions,
      Boolean(text),
      Boolean(value),
      Boolean(label),
      Boolean(hint),
      Boolean(state.scrollable),
    ]);
    return;
  });
  return JSON.stringify([node.origin, node.className, frontier]);
}

function markSeparated(nodes: Candidate[]): void {
  if (nodes.length < 2) return;
  // A positive-area rectangle cannot be separated from itself. Four extrema
  // suffice to find a non-overlapping peer without comparing all pairs.
  let maxLeft = -Infinity;
  let maxTop = -Infinity;
  let minRight = Infinity;
  let minBottom = Infinity;
  for (const { node } of nodes) {
    const b = node.bounds;
    maxLeft = Math.max(maxLeft, b.x);
    maxTop = Math.max(maxTop, b.y);
    minRight = Math.min(minRight, b.x + b.width);
    minBottom = Math.min(minBottom, b.y + b.height);
  }
  for (const branch of nodes) {
    const b = branch.node.bounds;
    if (
      b.x >= minRight ||
      b.y >= minBottom ||
      b.x + b.width <= maxLeft ||
      b.y + b.height <= maxTop
    ) {
      branch.grouped = true;
    }
  }
}

export function restoreGroups(branches: Branch[]) {
  if (branches.length < 2) return;
  const candidates = branches.filter((branch): branch is Candidate => {
    if (!("leaves" in branch)) return false;
    const { width, height } = branch.node.bounds;
    return width > 0 && height > 0;
  });
  if (candidates.length < 2) return;
  // Avoid walking a growing subtree for each smaller sibling in a deep layout.
  for (const sameSize of Map.groupBy(candidates, (item) => item.leaves).values()) {
    if (sameSize.length < 2) continue;
    for (const peers of Map.groupBy(sameSize, signature).values()) markSeparated(peers);
  }
}
