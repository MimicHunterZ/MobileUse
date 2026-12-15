import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import type { DisplayNode } from "./tree-compression.ts";
import { walkTree } from "./tree-walk.ts";

interface Branch {
  representative: RawNode;
  frontier: RawNode[];
  liftable: boolean;
}

function signature({ representative, frontier }: Branch): string {
  return JSON.stringify([
    representative.origin,
    representative.className,
    frontier.map(({ origin, role, actions, text, value, label, hint, state }) => [
      origin,
      role,
      actions,
      Boolean(text),
      Boolean(value),
      Boolean(label),
      Boolean(hint),
      Boolean(state.scrollable),
    ]),
  ]);
}

function markSeparated(nodes: RawNode[], groups: Set<number>): void {
  if (nodes.length < 2) return;
  // A positive-area rectangle cannot be separated from itself. Four extrema
  // suffice to find a non-overlapping peer without comparing all pairs.
  let maxLeft = -Infinity;
  let maxTop = -Infinity;
  let minRight = Infinity;
  let minBottom = Infinity;
  for (const { bounds: b } of nodes) {
    maxLeft = Math.max(maxLeft, b.x);
    maxTop = Math.max(maxTop, b.y);
    minRight = Math.min(minRight, b.x + b.width);
    minBottom = Math.min(minBottom, b.y + b.height);
  }
  for (const { id, bounds: b } of nodes) {
    if (
      b.x >= minRight ||
      b.y >= minBottom ||
      b.x + b.width <= maxLeft ||
      b.y + b.height <= maxTop
    ) {
      groups.add(id);
    }
  }
}

function matchSiblings(branches: Branch[], groups: Set<number>): void {
  const candidates = branches.filter(
    ({ representative: { bounds }, frontier }) =>
      frontier.length > 1 && bounds.width > 0 && bounds.height > 0,
  );
  if (candidates.length < 2) return;
  const buckets = new Map<string, RawNode[]>();
  for (const candidate of candidates) {
    const key = signature(candidate);
    const peers = buckets.get(key);
    if (peers) peers.push(candidate.representative);
    else buckets.set(key, [candidate.representative]);
  }
  for (const peers of buckets.values()) markSeparated(peers, groups);
}

function lift(branch: Branch, parent: RawNode): void {
  if (!branch.liftable) return;
  const child = branch.representative;
  const a = child.bounds;
  const b = parent.bounds;
  if (
    parent.origin === child.origin &&
    a.x === b.x &&
    a.y === b.y &&
    a.width === b.width &&
    a.height === b.height
  ) {
    branch.representative = parent;
  } else {
    branch.liftable = false;
  }
}

export function findRepeatedGroups(roots: DisplayNode[]): Set<number> {
  const groups = new Set<number>();

  for (const { node: display } of walkTree(roots)) {
    // Each of two candidates needs at least two independently kept descendants.
    if (display.children.length < 4) continue;
    const frontier = new Set(display.children.map((child) => child.node));
    const pending: (() => void)[] = [];
    function collect(node: RawNode, into: Branch[]) {
      if (frontier.has(node)) {
        into.push({ representative: node, frontier: [node], liftable: false });
        return;
      }
      if (node.visibility?.kind === "hidden") return;
      const children: Branch[] = [];
      pending.push(() => {
        if (!children.length) return;
        if (node.visibility?.kind === "offscreen") {
          for (const child of children) {
            child.liftable = false;
            into.push(child);
          }
          return;
        }
        if (children.length === 1 && children[0]) {
          lift(children[0], node);
          into.push(children[0]);
          return;
        }
        matchSiblings(children, groups);
        into.push({
          representative: node,
          frontier: children.flatMap((child) => child.frontier),
          liftable: true,
        });
      });
      for (const child of node.children?.toReversed() ?? [])
        pending.push(() => collect(child, children));
    }
    const branches: Branch[] = [];
    for (const child of display.node.children ?? []) {
      collect(child, branches);
      for (let next = pending.pop(); next; next = pending.pop()) next();
    }
    matchSiblings(branches, groups);
  }
  return groups;
}
