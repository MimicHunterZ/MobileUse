import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  type FindResult,
  type InputUi,
  isPageContentNode,
  type PageNode,
  type RawNode,
  type TreeGetJsonResult,
  validateCompleteTree,
} from "@mimichunterz/mobileuse-protocol";

function index<T extends { id: number; children?: T[] }>(roots: T[]) {
  const entries = new Map<number, T>();
  const pending = [...roots];
  for (const item of pending) {
    assert(Number.isSafeInteger(item.id) && item.id > 0, `Invalid id ${item.id}`);
    assert(!entries.has(item.id), `Duplicate id @${item.id}`);
    entries.set(item.id, item);
    if (item.children) for (const child of item.children) pending.push(child);
  }
  return entries;
}

export function checkJson(actual: unknown, expected: unknown) {
  const pending = [{ actual, expected }];
  for (let pair = pending.pop(); pair; pair = pending.pop()) {
    const { actual: left, expected: right } = pair;
    if (Object.is(left, right)) continue;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") {
      assert.equal(left, right);
      continue;
    }
    assert.equal(Array.isArray(left), Array.isArray(right));
    const keys = Object.keys(right);
    assert.equal(Object.keys(left).length, keys.length);
    for (const key of keys) {
      assert(Object.hasOwn(left, key), `Missing field ${key}`);
      pending.push({ actual: Reflect.get(left, key), expected: Reflect.get(right, key) });
    }
  }
}

export function assertSnapshotIntegrity(full: { tree: RawNode[]; pages?: PageNode[] }) {
  const nodes = index(full.tree);
  const pages = index(full.pages ?? []);
  for (const page of pages.values()) {
    assert(!nodes.has(page.id), `Duplicate id @${page.id}`);
    if (page.rootId !== undefined) {
      assert(nodes.has(page.rootId), `Page @${page.id}: invalid rootId @${page.rootId}`);
    }
  }
  for (const { id, visibility, touch, occlusion } of nodes.values()) {
    if (visibility?.kind === "blocked") {
      assert(nodes.has(visibility.byId), `@${id}: invalid visibility.byId @${visibility.byId}`);
    }
    for (const byId of touch?.blockerIds ?? []) {
      assert(nodes.has(byId), `@${id}: invalid touch blocker @${byId}`);
    }
    for (const { byId } of occlusion?.blockers ?? []) {
      assert(nodes.has(byId), `@${id}: invalid occlusion blocker @${byId}`);
    }
  }
  return { nodes, pages };
}

export type JsonView = Omit<TreeGetJsonResult, "tree" | "pages"> & {
  tree: RawNode[];
  pages?: PageNode[];
};
export type YamlRow = string | { [key: string]: string | YamlRow[] };
export type YamlView = {
  snapshotPath: string;
  snapshotId: string;
  tree: YamlRow[];
  pages?: YamlRow[];
};

function checkRows(rows: YamlRow[], source: Map<number, PageNode | RawNode>) {
  const seen = new Set<number>();
  const pending = [...rows];
  for (const row of pending) {
    const entries = typeof row === "string" ? [[row, null] as const] : Object.entries(row);
    assert.equal(entries.length, 1);
    const entry = entries[0];
    assert(entry);
    const [key, value] = entry;
    if (Array.isArray(value)) for (const child of value) pending.push(child);
    const match = /^(.*?) @(\d+)(?: \[(.*)\])?$/s.exec(key);
    assert(match, key);
    const id = Number(match[2]);
    const item = source.get(id);
    assert(item && item.simpleName === match[1], `Unknown row: ${key}`);
    assert(!seen.has(id), `Duplicate row: ${key}`);
    seen.add(id);
    if ("origin" in item) {
      const meta = (match[3] ?? "").replace(/"(?:\\.|[^"\\])*"/g, "");
      const blocker = /(?:^|, )blocked\?? by @(\d+)/.exec(meta);
      assert.equal(
        blocker?.[1],
        item.visibility?.kind === "blocked" ? String(item.visibility.byId) : undefined,
        key,
      );
    } else {
      assert.equal(match[3], item.rootId === undefined ? undefined : `root=@${item.rootId}`, key);
    }
  }
  return seen;
}

const VALUE_FLAGS = new Set([
  "-d",
  "--device",
  "-a",
  "--app",
  "-l",
  "--lock",
  "--timeout",
  "--ttl",
  "--note",
  "--format",
  "--class",
  "--id",
]);

function parseTreeArgs(args: string[]) {
  let ref: string | undefined;
  let full = false;
  let depth = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg) continue;
    if (arg === "--full") {
      full = true;
      continue;
    }
    if (arg === "--depth" || arg.startsWith("--depth=")) {
      depth = true;
      if (arg === "--depth") i++;
      continue;
    }
    if (VALUE_FLAGS.has(arg)) {
      i++;
      continue;
    }
    if (arg.startsWith("-")) continue;
    if (/^@\d+$/.test(arg)) ref ??= arg;
  }
  return { ref, full, depth };
}

function pageRanges(roots: RawNode[], displayed: Set<number>) {
  const ranges = new Map<number, { start: number; end: number; content: number }>();
  const pending = roots.toReversed();
  let count = 0;
  while (pending.length) {
    const node = pending.pop();
    assert(node);
    const range = ranges.get(node.id);
    if (range) {
      range.end = ranges.size;
      range.content = count - range.content;
      continue;
    }
    ranges.set(node.id, { start: ranges.size, end: 0, content: count });
    if (displayed.has(node.id) && isPageContentNode(node)) count++;
    pending.push(node);
    for (const child of node.children?.toReversed() ?? []) pending.push(child);
  }
  return ranges;
}

function hasVisibleDescendantPage(page: PageNode, nodes: Map<number, RawNode>): boolean {
  const pending = [...(page.children ?? [])];
  for (const child of pending) {
    if (child.rootId !== undefined) {
      if (nodes.get(child.rootId)?.visibility?.kind !== "hidden") return true;
    } else if (!child.children?.length) {
      return true;
    }
    if (child.children) for (const grandChild of child.children) pending.push(grandChild);
  }
  return false;
}

type SnapshotView = YamlView | JsonView | FindResult | Extract<InputUi, { kind: "full" | "diff" }>;
type SavedSnapshot = Pick<JsonView, "snapshotId" | "tree" | "pages" | "screen" | "truncated">;

export function checkSnapshot(view: SnapshotView, args: string[]) {
  const full: SavedSnapshot = JSON.parse(readFileSync(view.snapshotPath, "utf8"));
  checkSnapshotView(view, args, full);
  return full;
}

export function checkSnapshotView(view: SnapshotView, args: string[], full: SavedSnapshot) {
  assert.equal(full.snapshotId, view.snapshotId);
  assert.equal(full.screen.unit, "px");
  const checked = validateCompleteTree({
    screen: full.screen,
    roots: full.tree,
    pages: full.pages,
    truncated: full.truncated,
  });
  if (!checked.ok) assert.fail(checked.message);
  const { nodes, pages } = assertSnapshotIntegrity(full);
  if ("kind" in view) {
    assert(!("truncated" in full));
    return;
  }
  if ("matches" in view) {
    const parents = new Map<number, string>();
    for (const node of nodes.values()) {
      for (const child of node.children ?? []) parents.set(child.id, `@${node.id}`);
    }
    for (const match of view.matches) {
      const node = nodes.get(Number(match.ref.slice(1)));
      assert(node && match.ref === `@${node.id}`, match.ref);
      assert.equal(match.parent, parents.get(node.id), match.ref);
      assert.equal(match.className, node.simpleName, match.ref);
      assert.equal(match.disabled, node.state.enabled ? undefined : true, match.ref);
      assert.deepEqual(match.actions, node.actions, match.ref);
      for (const key of ["text", "label", "hint", "value", "testId"] as const) {
        assert.equal(match[key], node[key], match.ref);
      }
    }
    return;
  }

  const parsed = parseTreeArgs(args);
  const ref = parsed.ref;
  const id = Number(ref?.slice(1));
  const root = nodes.get(pages.get(id)?.rootId ?? id);
  if (ref) {
    assert(root, ref);
    assert.equal(view.pages, undefined);
    assert.equal(view.tree.length, 1, ref);
  }
  function checkPageIds(shown: Set<number>, displayed: Set<number>) {
    let ranges: ReturnType<typeof pageRanges> | undefined;
    for (const page of pages.values()) {
      const hidden =
        page.rootId !== undefined && nodes.get(page.rootId)?.visibility?.kind === "hidden";
      if (!parsed.full && hidden) {
        assert(!shown.has(page.id), `Unexpected hidden page @${page.id}`);
        continue;
      }
      if (
        !parsed.full &&
        page.rootId === undefined &&
        page.children?.length &&
        !hasVisibleDescendantPage(page, nodes)
      ) {
        assert(!shown.has(page.id), `Unexpected empty page @${page.id}`);
        continue;
      }
      if (shown.has(page.id)) continue;
      const child = page.children?.[0];
      const message = `Missing page @${page.id}`;
      assert(
        !parsed.full &&
          page.isContainer &&
          !page.isPresented &&
          page.rootId !== undefined &&
          page.children?.length === 1 &&
          child?.rootId !== undefined &&
          !child.isPresented,
        message,
      );
      if (!parsed.depth) assert(displayed.has(page.rootId) && displayed.has(child.rootId), message);
      ranges ??= pageRanges(full.tree, displayed);
      const outer = ranges.get(page.rootId);
      const inner = ranges.get(child.rootId);
      assert(
        outer &&
          inner &&
          outer.start <= inner.start &&
          outer.end >= inner.end &&
          outer.content === inner.content,
        message,
      );
    }
  }
  const scope = root ? index([root]) : nodes;
  if ("screen" in view) {
    assert.deepEqual(view.screen, full.screen);
    if (parsed.full || ref) checkJson(view.pages, ref ? undefined : full.pages);
    else {
      const shown = index(view.pages ?? []);
      checkPageIds(new Set(shown.keys()), new Set(index(view.tree).keys()));
      for (const { children: _, ...page } of shown.values()) {
        const original = pages.get(page.id);
        assert(original, `Unknown page @${page.id}`);
        const { children: _children, ...expected } = original;
        assert.deepEqual(page, expected);
      }
    }
    if (parsed.full && !parsed.depth) {
      checkJson(view.tree, root ? [root] : full.tree);
      return;
    }
    if (root) assert.equal(view.tree[0]?.id, root.id);
    for (const { children: _, ...node } of index(view.tree).values()) {
      const original = scope.get(node.id);
      assert(original, `Unknown node @${node.id}`);
      const { children: _children, ...expected } = original;
      checkJson(node, expected);
    }
    return;
  }
  const shown = checkRows(view.tree, scope);
  if (!ref) checkPageIds(checkRows(view.pages ?? [], pages), shown);
  if (root) assert.equal(shown.values().next().value, root.id);
}
