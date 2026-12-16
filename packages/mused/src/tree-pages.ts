import { isPageContentNode, type PageNode } from "@mimichunterz/mobileuse-protocol";
import type { DisplayNode } from "./tree-compression.ts";
import { walkTree } from "./tree-walk.ts";

interface Interval {
  start: number;
  end: number;
  content: number;
}

function indexRoots(roots: DisplayNode[], anchors: Set<number>) {
  const intervals = new Map<number, Interval>();
  const pending: { depth: number; range: Interval }[] = [];
  let position = 0;
  let content = 0;
  function finish(depth: number) {
    for (let last = pending.at(-1); last && last.depth >= depth; last = pending.at(-1)) {
      pending.pop();
      const { range } = last;
      range.end = position;
      range.content = content - range.content;
    }
  }
  for (const {
    node: { node },
    depth,
  } of walkTree(roots)) {
    finish(depth);
    if (anchors.has(node.id)) {
      const range = { start: position, end: position, content };
      pending.push({ depth, range });
      intervals.set(node.id, range);
    }
    position++;
    if (isPageContentNode(node)) content++;
  }
  finish(0);
  return intervals;
}

export function summarizePages(
  pages: PageNode[],
  hidden: ReadonlySet<number>,
  roots: DisplayNode[],
  anchors: Set<number>,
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
  interface Frame {
    node?: PageNode;
    source: readonly PageNode[];
    index: number;
    out: PageNode[];
  }
  const stack: Frame[] = [{ source: pages, index: 0, out: [] }];
  while (stack.length > 0) {
    const top = stack.at(-1);
    if (!top) break;
    const next = top.source[top.index];
    if (next) {
      top.index++;
      stack.push({ node: next, source: next.children ?? [], index: 0, out: [] });
      continue;
    }
    stack.pop();
    const parent = stack.at(-1);
    if (!parent || !top.node) return top.out;
    const { node, out: children } = top;
    if (omit(node)) {
      parent.out.push(...children);
      continue;
    }
    if (node.rootId === undefined && node.children?.length && children.length === 0) continue;
    const page: PageNode = { ...node };
    if (children.length > 0) page.children = children;
    else delete page.children;
    parent.out.push(page);
  }
  return [];
}
