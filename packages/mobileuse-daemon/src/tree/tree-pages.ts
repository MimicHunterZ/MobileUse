import { isPageContentNode, type PageNode } from "@mimichunterz/mobileuse-protocol";
import type { DisplayNode } from "./tree-compression.ts";
import { visitTree } from "./tree-walk.ts";

interface Interval {
  start: number;
  end: number;
  content: number;
}

function indexRoots(roots: readonly DisplayNode[], anchors: ReadonlySet<number>) {
  const intervals = new Map<number, Interval>();
  let position = 0;
  let content = 0;
  visitTree<DisplayNode, Interval | null>(
    roots,
    null,
    ({ node }) => {
      const range = anchors.has(node.id) ? { start: position, end: position, content } : null;
      if (range) intervals.set(node.id, range);
      position++;
      if (isPageContentNode(node)) content++;
      return range;
    },
    (_, range) => {
      if (!range) return;
      range.end = position;
      range.content = content - range.content;
    },
  );
  return intervals;
}

export function summarizePages(
  pages: readonly PageNode[],
  hidden: ReadonlySet<number>,
  roots: readonly DisplayNode[],
  anchors: ReadonlySet<number>,
) {
  let intervals: Map<number, Interval> | undefined;
  function omit(page: PageNode) {
    if (page.rootId === undefined) return false;
    if (hidden.has(page.rootId)) return true;
    if (!page.isContainer || page.isPresented || page.children?.length !== 1) return false;
    const child = page.children[0];
    if (child?.rootId === undefined || child.isPresented) return false;
    intervals ??= indexRoots(roots, anchors);
    const outer = intervals.get(page.rootId);
    const inner = intervals.get(child.rootId);
    return Boolean(
      outer &&
        inner &&
        outer.start <= inner.start &&
        outer.end >= inner.end &&
        outer.content === inner.content,
    );
  }
  const result: PageNode[] = [];
  visitTree(
    pages,
    result,
    (node, parent) => (omit(node) ? parent : []),
    (node, children, parent) => {
      if (children === parent) return;
      if (node.rootId === undefined && node.children?.length && children.length === 0) return;
      const page = { ...node };
      if (children.length) page.children = children;
      else delete page.children;
      parent.push(page);
    },
  );
  return result;
}
