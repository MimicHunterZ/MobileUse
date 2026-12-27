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

function visitRows(
  { raw }: TreeSnapshot,
  visit: ((ref: string, fields: Fields) => void) | undefined,
) {
  const ids = new Set<number>();
  function collect(roots: (RawNode | PageNode)[], kind: "node" | "page") {
    for (const { node, parent, index } of walkTree(roots)) {
      if (ids.has(node.id))
        throw new RpcProtocolError("AMBIGUOUS", `Duplicate reference @${node.id} in UI comparison`);
      ids.add(node.id);
      if (!visit) continue;
      const { id, children: _, ...fields } = node;
      visit(`@${id}`, { kind, parent: parent ? `@${parent.id}` : null, index, ...fields });
    }
  }
  collect(raw.roots, "node");
  collect(raw.pages ?? [], "page");
}

function equal(left: unknown, right: unknown): boolean {
  if (left === right) return true;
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
  if (format === "text") {
    visitRows(previous, undefined);
    visitRows(snapshot, undefined);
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
  const before = new Map<string, Fields>();
  visitRows(previous, (ref, fields) => before.set(ref, fields));
  const added: Record<string, Fields> = {};
  const changed: Record<string, Fields> = {};
  visitRows(snapshot, (ref, fields) => {
    const original = before.get(ref);
    if (!original) {
      added[ref] = fields;
      return;
    }
    before.delete(ref);
    const update: Fields = {};
    for (const field of Object.keys(original)) {
      if (!equal(original[field], fields[field])) update[field] = fields[field] ?? null;
    }
    for (const field of Object.keys(fields)) {
      const value = fields[field];
      if (value !== undefined && !Object.hasOwn(original, field)) update[field] = value;
    }
    if (Object.keys(update).length) changed[ref] = update;
  });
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
