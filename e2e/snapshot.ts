import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parse } from "yaml";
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

export function checkSnapshot(view: { snapshotPath: string; snapshotId: string }) {
  const full = JSON.parse(readFileSync(view.snapshotPath, "utf8"));
  assert.equal(full.snapshotId, view.snapshotId);
  return assertSnapshotIntegrity(full);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const view = parse(readFileSync(0, "utf8"), { strict: true });
  checkSnapshot(view);
  process.stdout.write(JSON.stringify(view));
}
