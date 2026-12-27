import type { PageNode, RawNode } from "@mimichunterz/mobileuse-protocol";
import { findRepeatedGroups } from "./tree-groups.ts";
import { summarizePages } from "./tree-pages.ts";
import type { PixelTree } from "./tree-units.ts";
import { visitTree, walkTree } from "./tree-walk.ts";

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
      role === "group" ||
      (role !== undefined && structuralRoles.has(role.toLowerCase())) ||
      /(Dialog|Popup|TabLayout|TabBar|WebView)/.test(node.simpleName),
  );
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
  liftStart?: number;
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

  function enter(node: RawNode, parent: Parent): Parent | undefined {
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
      target.liftStart = parent.children.length;
      target.counters = emptyCounters();
    } else if (full || isRoot || shouldKeepNode(node, parent, anchorIds)) {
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
    return target;
  }

  // Offscreen descendants only contribute counters when some content is lifted.
  visitTree(roots, root, enter, (_, state, parent) => {
    if (state.liftStart === undefined || parent.children.length === state.liftStart) return;
    for (const key of counterKeys) parent.counters[key] += state.counters[key];
  });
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

export function buildDisplay(raw: PixelTree, options: TreeOptions) {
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

export function buildDisplayTree(raw: PixelTree, options: TreeOptions = {}): DisplayNode[] {
  return buildDisplay(raw, options).roots;
}
