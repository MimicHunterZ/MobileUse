import {
  checkSchema,
  type GestureBinding,
  GestureBindingSchema,
  type PageNode,
  type RawNode,
  type UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { findRepeatedGroups } from "./tree-groups.ts";

export interface TreeCounters {
  folded: number;
  hidden: number;
  below: number;
  above: number;
  left: number;
  right: number;
  offscreen: number;
  deeper: number;
  collapsedNodes: number;
}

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

function mergeCounters(target: TreeCounters, source: TreeCounters): void {
  target.folded += source.folded;
  target.hidden += source.hidden;
  target.below += source.below;
  target.above += source.above;
  target.left += source.left;
  target.right += source.right;
  target.offscreen += source.offscreen;
  target.deeper += source.deeper;
  target.collapsedNodes += source.collapsedNodes;
}

export interface DisplayNode {
  node: RawNode;
  counters: TreeCounters;
  collapsedBlocked: boolean;
  children: DisplayNode[];
}

function isStructuralNode(
  node: RawNode,
  isRoot: boolean,
  parentOrigin: string | undefined,
): boolean {
  if (isRoot) return true;
  if (node.state.scrollable) return true;
  if (parentOrigin !== undefined && node.origin !== parentOrigin) return true;
  const roleLower = node.role?.toLowerCase();
  if (roleLower === "dialog" || roleLower === "tab" || roleLower === "tablist") {
    return true;
  }
  if (/(Dialog|Popup|TabLayout|TabBar|WebView)/.test(node.simpleName)) {
    return true;
  }
  return false;
}

function collectPageAnchorIds(pages?: readonly PageNode[], into = new Set<number>()): Set<number> {
  if (!pages) return into;
  for (const page of pages) {
    if (page.rootId !== undefined) into.add(page.rootId);
    if (page.children) collectPageAnchorIds(page.children, into);
  }
  return into;
}

export function gestureBinding(node: RawNode): GestureBinding | undefined {
  const binding = node.ext?.gesture;
  return binding && checkSchema(GestureBindingSchema, binding) ? binding : undefined;
}

function shouldKeepNode(
  node: RawNode,
  isRoot: boolean,
  parentOrigin: string | undefined,
  anchorIds: ReadonlySet<number>,
  parentDisabled: boolean,
): boolean {
  if (isRoot) return true;
  if (anchorIds.has(node.id)) return true;
  if (node.role === "group" || (!node.state.enabled && !parentDisabled)) return true;
  if (node.actions.length > 0) return true;
  if (node.state.checked !== undefined || node.state.selected || node.state.focused) return true;
  if (node.text || node.value || gestureBinding(node)) return true;
  if (node.label !== undefined && node.label.length > 0) return true;
  if (node.hint !== undefined && node.hint.length > 0) return true;
  if (isStructuralNode(node, isRoot, parentOrigin)) return true;
  if (node.visibility?.kind === "blocked") return true;
  return false;
}

function countVisibleSubtreeNodes(node: RawNode): number {
  let count = 0;
  for (const child of node.children ?? []) {
    const vis = child.visibility?.kind;
    if (vis === "hidden" || vis === "offscreen") continue;
    count += 1 + countVisibleSubtreeNodes(child);
  }
  return count;
}

function countDisplaySubtree(nodes: readonly DisplayNode[]): number {
  let total = 0;
  for (const item of nodes) {
    total += 1 + countDisplaySubtree(item.children);
  }
  return total;
}

interface ReduceOutcome {
  kept: DisplayNode[];
  counters: TreeCounters;
}

function reduceNode(
  node: RawNode,
  isRoot: boolean,
  isExplicitRoot: boolean,
  parentScrollable: boolean,
  parentOrigin: string | undefined,
  full: boolean,
  anchorIds: ReadonlySet<number>,
  parentDisabled: boolean,
): ReduceOutcome {
  const counters = emptyCounters();
  const inDisabled = parentDisabled || !node.state.enabled;

  if (full) {
    const children: DisplayNode[] = [];
    for (const child of node.children ?? []) {
      const sub = reduceNode(
        child,
        false,
        false,
        Boolean(node.state.scrollable),
        node.origin,
        true,
        anchorIds,
        inDisabled,
      );
      children.push(...sub.kept);
    }
    return {
      kept: [{ node, counters, collapsedBlocked: false, children }],
      counters: emptyCounters(),
    };
  }

  // Explicit @ref root is always retained even if hidden or pure layout.
  if (!isExplicitRoot && node.visibility?.kind === "hidden") {
    counters.hidden += 1;
    return { kept: [], counters };
  }

  // Whole-layer blocked modal collapse (window root or container marked blocked with children).
  if (
    !isExplicitRoot &&
    node.visibility?.kind === "blocked" &&
    (node.children?.length ?? 0) > 0 &&
    (isRoot || node.actions.length === 0)
  ) {
    const collapsedCount = countVisibleSubtreeNodes(node);
    const nodeCounters = emptyCounters();
    nodeCounters.collapsedNodes = collapsedCount;
    return {
      kept: [{ node, counters: nodeCounters, collapsedBlocked: true, children: [] }],
      counters: emptyCounters(),
    };
  }

  // Post-order traverse children first.
  const keptChildren: DisplayNode[] = [];
  const childCounters = emptyCounters();
  const inScrollable = parentScrollable || Boolean(node.state.scrollable);

  for (const child of node.children ?? []) {
    const sub = reduceNode(
      child,
      false,
      false,
      inScrollable,
      node.origin,
      false,
      anchorIds,
      inDisabled,
    );
    keptChildren.push(...sub.kept);
    mergeCounters(childCounters, sub.counters);
  }

  // An offscreen view can draw descendants outside its bounds when it does not clip.
  if (!isExplicitRoot && node.visibility?.kind === "offscreen") {
    if (parentScrollable && node.visibility.direction) {
      counters[node.visibility.direction] += 1;
    } else {
      counters.offscreen += 1;
    }
    if (keptChildren.length > 0) mergeCounters(counters, childCounters);
    return { kept: keptChildren, counters };
  }

  // Keep if explicit root or meets keep criteria.
  if (isExplicitRoot || shouldKeepNode(node, isRoot, parentOrigin, anchorIds, parentDisabled)) {
    return {
      kept: [{ node, counters: childCounters, collapsedBlocked: false, children: keptChildren }],
      counters: emptyCounters(),
    };
  }

  // Fold pure layout wrapper, lifting kept children & accumulating folded count.
  childCounters.folded += 1;
  return {
    kept: keptChildren,
    counters: childCounters,
  };
}

function applyDepthLimit(
  nodes: DisplayNode[],
  currentDepth: number,
  maxDepth: number,
): DisplayNode[] {
  return nodes.map((item) => {
    if (currentDepth >= maxDepth) {
      const dropped = countDisplaySubtree(item.children);
      if (dropped > 0) {
        return {
          ...item,
          counters: { ...item.counters, deeper: item.counters.deeper + dropped },
          children: [],
        };
      }
      return { ...item, children: [] };
    }
    return {
      ...item,
      children: applyDepthLimit(item.children, currentDepth + 1, maxDepth),
    };
  });
}

export interface TreeOptions {
  full?: boolean;
  depth?: number;
  explicitRoot?: boolean;
}

export function buildDisplayTree(raw: UiGetTreeResult, options: TreeOptions = {}): DisplayNode[] {
  const full = Boolean(options.full);
  const explicitRoot = Boolean(options.explicitRoot);
  const anchorIds = collectPageAnchorIds(raw.pages);
  const reduce = () =>
    raw.roots.flatMap(
      (root) => reduceNode(root, true, explicitRoot, false, undefined, full, anchorIds, false).kept,
    );
  let result = reduce();
  if (!full) {
    const groups = findRepeatedGroups(result);
    if (groups.size) {
      for (const id of groups) anchorIds.add(id);
      result = reduce();
    }
  }
  return options.depth === undefined ? result : applyDepthLimit(result, 1, options.depth);
}
