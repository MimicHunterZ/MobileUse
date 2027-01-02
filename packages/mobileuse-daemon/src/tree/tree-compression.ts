import type {
  PageNode,
  TreeCounters as ProtocolCounters,
  RawNode,
} from "@mimichunterz/mobileuse-protocol";
import { type Branch, restoreGroups } from "./tree-groups.ts";
import { summarizePages } from "./tree-pages.ts";
import { type PixelTree, sameRect } from "./tree-units.ts";
import { mapTree, visitTree, walkTree } from "./tree-walk.ts";

export type TreeCounters = Required<Omit<ProtocolCounters, "nodes">> & { collapsedNodes: number };

function emptyCounters(): TreeCounters {
  return {
    folded: 0,
    hidden: 0,
    below: 0,
    above: 0,
    left: 0,
    right: 0,
    offscreen: 0,
    deeper: 0,
    collapsedNodes: 0,
  };
}

export const counterKeys = Object.keys(emptyCounters()) as readonly (keyof TreeCounters)[];

export function counterName(key: keyof TreeCounters) {
  return key === "collapsedNodes" ? "nodes" : key;
}

export interface DisplayNode {
  node: RawNode;
  counters: TreeCounters;
  collapsedBlocked: boolean;
  children: DisplayNode[];
}

function collectPageAnchorIds(pages?: readonly PageNode[]): Set<number> {
  const into = new Set<number>();
  for (const { node: page } of walkTree(pages ?? [])) {
    if (page.rootId !== undefined) into.add(page.rootId);
  }
  return into;
}

const structuralRoles = new Set(["dialog", "tab", "tablist"]);

function shouldKeepNode(node: RawNode, parent: Parent, anchors: ReadonlySet<number>) {
  const { role, state, gesture } = node;
  return Boolean(
    anchors.has(node.id) ||
      node.actions.length > 0 ||
      state.checked !== undefined ||
      state.selected ||
      state.focused ||
      state.scrollable ||
      (!state.enabled && !parent.disabled) ||
      node.text ||
      node.value ||
      node.label ||
      node.hint ||
      (gesture && gesture.tree.kind !== "physicalButtonPress") ||
      node.visibility?.kind === "blocked" ||
      (parent.origin !== undefined && node.origin !== parent.origin) ||
      (role !== undefined && structuralRoles.has(role.toLowerCase())),
  );
}

interface Parent {
  origin?: string;
  scrollable?: boolean;
  disabled?: boolean;
  kind: "window" | "lift" | "fold" | "keep" | "blocked";
  branches: Branch[];
  start: number;
  counters: TreeCounters;
}

function addCounters(into: TreeCounters, from: TreeCounters) {
  for (const key of counterKeys) into[key] += from[key];
}

function display(node: RawNode, counters = emptyCounters(), collapsedBlocked = false): DisplayNode {
  return { node, counters, children: [], collapsedBlocked };
}

// Only flatten a fork once we know which ancestors will be displayed.
function displayChildren(branches: Branch[], counters: TreeCounters) {
  if (branches.every((branch) => "collapsedBlocked" in branch)) return branches;
  const root: Pick<DisplayNode, "children" | "counters"> = { children: [], counters };
  visitTree(branches, root, (branch, parent) => {
    if ("collapsedBlocked" in branch) {
      parent.children.push(branch);
      return;
    }
    if (!branch.grouped) {
      parent.counters.folded++;
      addCounters(parent.counters, branch.outerCounters);
      addCounters(parent.counters, branch.counters);
      return parent;
    }
    addCounters(parent.counters, branch.outerCounters);
    const group = display(branch.node, branch.counters);
    parent.children.push(group);
    return group;
  });
  return root.children;
}

function finishBranch(node: RawNode, level: Parent, parent: Parent) {
  if (level === parent) return;
  const { kind, branches, counters } = level;
  if (kind === "lift" || kind === "window") {
    // Offscreen containers append directly to the nearest visible ancestor.
    if (branches.length > level.start) addCounters(parent.counters, counters);
    return;
  }
  if (kind === "fold" && branches.length < 2) {
    counters.folded++;
    const child = branches[0];
    if (child) parent.branches.push(child);
    // Only a direct child can extend a chain of equal-bounds wrappers.
    if (child && "leaves" in child && node.children?.includes(child.outer)) {
      const outer = child.outer;
      if (outer.origin === node.origin && sameRect(node.bounds, outer.bounds)) {
        child.outer = node;
        // Keep a Flutter local business wrapper from being replaced by an outer framework wrapper.
        if (!child.node.flutter?.local || node.flutter?.local) {
          child.node = node;
          addCounters(child.counters, child.outerCounters);
          addCounters(child.counters, counters);
          child.outerCounters = emptyCounters();
        } else {
          addCounters(child.outerCounters, counters);
        }
        return;
      }
    }
    addCounters(parent.counters, counters);
    return;
  }

  restoreGroups(branches);
  if (kind === "fold") {
    let leaves = 0;
    for (const child of branches) leaves += "leaves" in child ? child.leaves : 1;
    parent.branches.push({
      node,
      outer: node,
      counters,
      outerCounters: emptyCounters(),
      children: branches,
      leaves,
      grouped: false,
    });
    return;
  }
  const kept = display(node, counters, kind === "blocked");
  kept.children = displayChildren(branches, counters);
  parent.branches.push(kept);
}

function reduceTree(
  roots: readonly RawNode[],
  { explicitRoot }: TreeOptions,
  anchorIds: ReadonlySet<number>,
  hiddenPages: Set<number>,
): DisplayNode[] {
  const root: Parent = { kind: "window", branches: [], start: 0, counters: emptyCounters() };
  let remaining = explicitRoot ? 0 : anchorIds.size;
  const skippedChildren: RawNode[][] = [];

  function recordPage(node: RawNode) {
    if (!remaining) return;
    if (anchorIds.has(node.id)) {
      remaining--;
      if (node.visibility?.kind === "hidden") hiddenPages.add(node.id);
    }
  }

  function enter(node: RawNode, parent: Parent): Parent | undefined {
    const isRoot = parent === root;
    const explicit = isRoot && explicitRoot;
    const visibility = explicit ? undefined : node.visibility;
    recordPage(node);
    if (
      visibility?.kind === "hidden" ||
      (parent.kind === "blocked" && visibility?.kind === "offscreen")
    ) {
      if (parent.kind !== "blocked") parent.counters.hidden++;
      if (remaining && node.children?.length) skippedChildren.push(node.children);
      return;
    }
    if (parent.kind === "blocked") {
      parent.counters.collapsedNodes++;
      return parent;
    }

    let kind: Parent["kind"] = "keep";
    if (visibility?.kind === "offscreen") {
      const key = parent.scrollable && visibility.direction ? visibility.direction : "offscreen";
      parent.counters[key]++;
      kind = parent.kind === "window" ? "window" : "lift";
    } else if (
      visibility?.kind === "blocked" &&
      node.children?.length &&
      (isRoot || node.actions.length === 0)
    ) {
      kind = "blocked";
    } else if (!isRoot && !shouldKeepNode(node, parent, anchorIds)) {
      // Promoted roots have no common displayed parent and cannot form a group.
      kind = parent.kind === "window" ? "window" : "fold";
    }
    const branches = kind === "window" || kind === "lift" ? parent.branches : [];
    return {
      kind,
      origin: node.origin,
      disabled: parent.disabled || !node.state.enabled,
      scrollable: parent.scrollable || Boolean(node.state.scrollable),
      branches,
      start: branches.length,
      counters: emptyCounters(),
    };
  }

  visitTree(roots, root, enter, finishBranch);
  // Page ownership can cross a pruned UI branch. Only search it for unresolved roots.
  for (const children of skippedChildren) {
    if (!remaining) break;
    for (const { node } of walkTree(children)) {
      recordPage(node);
      if (!remaining) break;
    }
  }
  return displayChildren(root.branches, root.counters);
}

function applyDepthLimit(nodes: DisplayNode[], maxDepth: number): void {
  for (const { node, depth } of walkTree(nodes)) {
    if (depth + 1 < maxDepth) continue;
    for (const _ of walkTree(node.children)) node.counters.deeper++;
    node.children = [];
  }
}

export interface TreeOptions {
  full?: boolean;
  depth?: number;
  explicitRoot?: boolean;
}

export function buildDisplay(raw: PixelTree, options: TreeOptions) {
  const anchors = collectPageAnchorIds(options.full ? undefined : raw.pages);
  const hidden = new Set<number>();
  const result = options.full
    ? mapTree(raw.roots, display)
    : reduceTree(raw.roots, options, anchors, hidden);
  const pages =
    options.explicitRoot || !raw.pages?.length
      ? undefined
      : options.full
        ? raw.pages
        : summarizePages(raw.pages, hidden, result, anchors);
  if (options.depth !== undefined) applyDepthLimit(result, options.depth);
  return { roots: result, pages: pages?.length ? pages : undefined };
}

export function buildDisplayTree(raw: PixelTree, options: TreeOptions = {}): DisplayNode[] {
  return buildDisplay(raw, options).roots;
}
