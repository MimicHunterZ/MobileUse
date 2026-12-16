import {
  gestureBinding,
  type PageNode,
  type RawNode,
  type UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { findRepeatedGroups } from "./tree-groups.ts";
import { summarizePages } from "./tree-pages.ts";
import { walkTree } from "./tree-walk.ts";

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

function collectPageAnchorIds(pages?: readonly PageNode[]): Set<number> {
  const into = new Set<number>();
  for (const { node: page } of walkTree(pages ?? [])) {
    if (page.rootId !== undefined) into.add(page.rootId);
  }
  return into;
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
  if (node.text || node.value) return true;
  const gesture = gestureBinding(node);
  if (gesture && gesture.tree.kind !== "physicalButtonPress") return true;
  if (node.label !== undefined && node.label.length > 0) return true;
  if (node.hint !== undefined && node.hint.length > 0) return true;
  if (isStructuralNode(node, isRoot, parentOrigin)) return true;
  if (node.visibility?.kind === "blocked") return true;
  return false;
}

function countVisibleSubtreeNodes(
  node: RawNode,
  recordPage: (node: RawNode, skipped: boolean) => void,
): number {
  let count = 0;
  const pending = [...(node.children ?? [])];
  for (const child of pending) {
    const vis = child.visibility?.kind;
    const skipped = vis === "hidden" || vis === "offscreen";
    recordPage(child, skipped);
    if (skipped) continue;
    count++;
    for (const next of child.children ?? []) pending.push(next);
  }
  return count;
}

interface Parent {
  origin?: string;
  scrollable: boolean;
  disabled: boolean;
  children: DisplayNode[];
  counters: TreeCounters;
}

function reduceTree(
  roots: RawNode[],
  full: boolean,
  explicitRoot: boolean,
  anchorIds: ReadonlySet<number>,
  hiddenPages: Set<number> | undefined,
): DisplayNode[] {
  const root: Parent = {
    children: [],
    counters: emptyCounters(),
    scrollable: false,
    disabled: false,
  };
  const pending: (() => void)[] = [];

  let remaining = hiddenPages ? anchorIds.size : 0;
  const skippedChildren: RawNode[][] = [];

  function recordPage(node: RawNode, skipped: boolean) {
    if (!remaining) return;
    if (anchorIds.has(node.id)) {
      remaining--;
      if (node.visibility?.kind === "hidden") hiddenPages?.add(node.id);
    }
    if (skipped && remaining && node.children?.length) skippedChildren.push(node.children);
  }

  function visit(node: RawNode, parent: Parent) {
    const isRoot = parent === root;
    const explicit = isRoot && explicitRoot;
    const visibility = full || explicit ? undefined : node.visibility;
    recordPage(node, visibility?.kind === "hidden");
    if (visibility?.kind === "hidden") {
      parent.counters.hidden++;
      return;
    }

    const target: Parent = {
      origin: node.origin,
      disabled: parent.disabled || !node.state.enabled,
      scrollable: parent.scrollable || Boolean(node.state.scrollable),
      children: parent.children,
      counters: parent.counters,
    };
    if (visibility?.kind === "offscreen") {
      const key = parent.scrollable && visibility.direction ? visibility.direction : "offscreen";
      parent.counters[key]++;
      const before = parent.children.length;
      target.counters = emptyCounters();
      // Offscreen descendants only contribute counters when some content is lifted.
      pending.push(() => {
        if (parent.children.length > before) mergeCounters(parent.counters, target.counters);
      });
    } else if (full || shouldKeepNode(node, isRoot, parent.origin, anchorIds, parent.disabled)) {
      const collapsedBlocked =
        visibility?.kind === "blocked" &&
        Boolean(node.children?.length) &&
        (isRoot || node.actions.length === 0);
      target.children = [];
      target.counters = emptyCounters();
      parent.children.push({
        node,
        counters: target.counters,
        children: target.children,
        collapsedBlocked,
      });
      if (collapsedBlocked) {
        target.counters.collapsedNodes = countVisibleSubtreeNodes(node, recordPage);
        return;
      }
    } else {
      parent.counters.folded++;
    }
    for (const child of node.children?.toReversed() ?? []) pending.push(() => visit(child, target));
  }

  for (const node of roots) {
    visit(node, root);
    for (let next = pending.pop(); next; next = pending.pop()) next();
  }
  // Page ownership can cross a pruned UI branch. Only search it for unresolved roots.
  for (const children of skippedChildren) {
    if (!remaining) break;
    for (const { node } of walkTree(children)) {
      recordPage(node, false);
      if (!remaining) break;
    }
  }
  return root.children;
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

export function buildDisplay(raw: UiGetTreeResult, options: TreeOptions) {
  const full = Boolean(options.full);
  const explicitRoot = Boolean(options.explicitRoot);
  const anchorIds = collectPageAnchorIds(raw.pages);
  const hiddenPages = new Set<number>();
  let result = reduceTree(
    raw.roots,
    full,
    explicitRoot,
    anchorIds,
    full || explicitRoot ? undefined : hiddenPages,
  );
  if (!full) {
    const groups = findRepeatedGroups(result);
    if (groups.size) {
      for (const id of groups) anchorIds.add(id);
      result = reduceTree(raw.roots, full, explicitRoot, anchorIds, undefined);
    }
  }
  const pages =
    explicitRoot || !raw.pages?.length
      ? undefined
      : full
        ? raw.pages
        : summarizePages(raw.pages, hiddenPages, result, anchorIds);
  if (options.depth !== undefined) applyDepthLimit(result, options.depth);
  return { roots: result, pages: pages?.length ? pages : undefined };
}

export function buildDisplayTree(raw: UiGetTreeResult, options: TreeOptions = {}): DisplayNode[] {
  return buildDisplay(raw, options).roots;
}
