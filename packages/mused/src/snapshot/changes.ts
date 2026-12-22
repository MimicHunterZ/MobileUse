import type {
  InputParams,
  InputUi,
  JsonValue,
  PageNode,
  RawNode,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { diffLines } from "../tree/tree-diff.ts";
import { serializeTreeText, snapshotLines } from "../tree/tree-text.ts";
import { walkTree } from "../tree/tree-walk.ts";
import type { TreeSnapshot } from "./snapshot-nodes.ts";

type Fields = Record<string, JsonValue>;

function checkReferences({ raw }: TreeSnapshot) {
  const ids = new Set<number>();
  for (const roots of [raw.roots, raw.pages ?? []]) {
    for (const { node } of walkTree<RawNode | PageNode>(roots)) {
      if (ids.has(node.id))
        throw new RpcProtocolError("AMBIGUOUS", `Duplicate reference @${node.id} in UI comparison`);
      ids.add(node.id);
    }
  }
}

function rows({ raw }: TreeSnapshot) {
  const result = new Map<string, Fields>();
  function collect(roots: (RawNode | PageNode)[], kind: "node" | "page") {
    const positions = new Map<number | undefined, number>();
    for (const { node, parent } of walkTree(roots)) {
      const { id, children: _, ...fields } = node;
      const ref = `@${id}`;
      const index = positions.get(parent?.id) ?? 0;
      positions.set(parent?.id, index + 1);
      result.set(ref, { kind, parent: parent ? `@${parent.id}` : null, index, ...fields });
    }
  }
  collect(raw.roots, "node");
  collect(raw.pages ?? [], "page");
  return result;
}

function equal(left: unknown, right: unknown): boolean {
  const pending = [{ left, right }];
  for (let entry = pending.pop(); entry; entry = pending.pop()) {
    const { left: a, right: b } = entry;
    if (a === b) continue;
    if (
      !a ||
      !b ||
      typeof a !== "object" ||
      typeof b !== "object" ||
      Array.isArray(a) !== Array.isArray(b)
    )
      return false;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(b, key)) return false;
      pending.push({ left: Reflect.get(a, key), right: Reflect.get(b, key) });
    }
  }
  return true;
}

export function describeChanges(
  previous: TreeSnapshot | undefined,
  snapshot: TreeSnapshot,
  format: NonNullable<InputParams["format"]>,
): InputUi {
  const { snapshotId, snapshotPath, raw } = snapshot;
  if (!previous)
    return {
      kind: "full",
      snapshotId,
      snapshotPath,
      text: serializeTreeText(snapshotId, raw, format === "text" ? { snapshotPath } : {}),
    };
  checkReferences(previous);
  checkReferences(snapshot);
  if (format === "text") {
    const lines = snapshotLines(snapshotId, snapshotPath);
    const diff = diffLines(previous.raw, raw);
    lines.push(diff.length ? "diff:" : "diff: none");
    for (const line of diff) lines.push(`  ${line}`);
    return {
      kind: "diff",
      snapshotId,
      snapshotPath,
      baseSnapshotId: previous.snapshotId,
      text: `${lines.join("\n")}\n`,
    };
  }
  const before = rows(previous);
  const added: Record<string, Fields> = {};
  const changed: Record<string, Fields> = {};
  for (const [ref, fields] of rows(snapshot)) {
    const original = before.get(ref);
    if (!original) {
      added[ref] = fields;
      continue;
    }
    before.delete(ref);
    const update: Fields = {};
    for (const field of new Set([...Object.keys(original), ...Object.keys(fields)])) {
      if (!equal(original[field], fields[field])) update[field] = fields[field] ?? null;
    }
    if (Object.keys(update).length) changed[ref] = update;
  }
  return {
    kind: "diff",
    snapshotId,
    snapshotPath,
    baseSnapshotId: previous.snapshotId,
    added,
    changed,
    removed: [...before.keys()],
    ...(!equal(previous.raw.screen, raw.screen) && { screen: raw.screen }),
  };
}
