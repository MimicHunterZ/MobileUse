import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
import type { FindResult, TreeGetJsonResult } from "../protocol/schema/daemon.ts";
import type { PageNode, RawNode } from "../protocol/schema/ui.ts";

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

function checkFullTree<T extends { children?: T[] }>(
  actual: T[] | undefined,
  expected: T[] | undefined,
) {
  const pending = [{ actual, expected }];
  for (const pair of pending) {
    if (!pair.actual || !pair.expected) {
      assert.equal(pair.actual, pair.expected);
      continue;
    }
    assert.equal(pair.actual.length, pair.expected.length);
    for (const [i, { children, ...node }] of pair.actual.entries()) {
      const original: T | undefined = pair.expected[i];
      assert(original);
      const { children: expectedChildren, ...fields } = original;
      assert.deepEqual(node, fields);
      pending.push({ actual: children, expected: expectedChildren });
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
  for (const { id, visibility, ext } of nodes.values()) {
    if (visibility?.kind === "blocked") {
      assert(nodes.has(visibility.byId), `@${id}: invalid visibility.byId @${visibility.byId}`);
    }
    for (const { byId } of ext?.occlusion?.blockers ?? []) {
      assert(nodes.has(byId), `@${id}: invalid occlusion blocker @${byId}`);
    }
  }
  return { nodes, pages };
}

type JsonView = Omit<TreeGetJsonResult, "tree" | "pages"> & { tree: RawNode[]; pages?: PageNode[] };
type YamlRow = string | { [key: string]: string | YamlRow[] };
type YamlView = { snapshotPath: string; snapshotId: string; tree: YamlRow[]; pages?: YamlRow[] };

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

export function checkSnapshot(view: YamlView | JsonView | FindResult, args: string[]) {
  checkSnapshotView(view, args, JSON.parse(readFileSync(view.snapshotPath, "utf8")));
}

export function checkSnapshotView(
  view: YamlView | JsonView | FindResult,
  args: string[],
  full: Pick<JsonView, "snapshotId" | "tree" | "pages" | "screen">,
) {
  assert.equal(full.snapshotId, view.snapshotId);
  const { nodes, pages } = assertSnapshotIntegrity(full);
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
  const scope = root ? index([root]) : nodes;
  if ("screen" in view) {
    assert.deepEqual(view.screen, full.screen);
    checkFullTree(view.pages, ref ? undefined : full.pages);
    if (parsed.full && !parsed.depth) {
      checkFullTree(view.tree, root ? [root] : full.tree);
      return;
    }
    if (root) assert.equal(view.tree[0]?.id, root.id);
    for (const { children: _, ...node } of index(view.tree).values()) {
      const original = scope.get(node.id);
      assert(original, `Unknown node @${node.id}`);
      const { children: _children, ...expected } = original;
      assert.deepEqual(node, expected);
    }
    return;
  }
  if (!ref) assert.equal(checkRows(view.pages ?? [], pages).size, pages.size);
  const shown = checkRows(view.tree, scope);
  if (root) assert.equal(shown.values().next().value, root.id);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const input = readFileSync(0, "utf8");
  const args = process.argv.slice(2);
  if (args[0] === "--json") {
    checkSnapshot(JSON.parse(input).data, args.slice(1));
  } else {
    const view = parse(input, { strict: true });
    checkSnapshot(view, args);
    process.stdout.write(JSON.stringify(view));
  }
}
