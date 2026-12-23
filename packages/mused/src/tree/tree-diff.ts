import type { PageNode, RawNode } from "@mimichunterz/mobileuse-protocol";
import { clipToken } from "./tree-clip.ts";
import { buildDisplay, type DisplayNode } from "./tree-compression.ts";
import { appendCounters, attributes, identifier, nodeLine } from "./tree-text.ts";
import type { PixelTree } from "./tree-units.ts";
import { walkTree } from "./tree-walk.ts";

interface Row {
  node: RawNode | PageNode;
  display?: DisplayNode;
  parent: Row | undefined;
  listContext?: { list: Row; item: Row };
  index: number;
  clipped: string | undefined;
}

interface DiffLine {
  text: string;
  children: DiffLine[];
}

function indexTree(raw: PixelTree) {
  const { pages, roots } = buildDisplay(raw, {});
  const rows = new Map<number, Row>();
  function collect(nodes: (DisplayNode | PageNode)[]) {
    const path: Row[] = [];
    const positions = new Map<Row | undefined, number>();
    for (const { node, depth } of walkTree(nodes)) {
      const parent = path[depth - 1];
      const index = positions.get(parent) ?? 0;
      positions.set(parent, index + 1);
      const row: Row =
        "node" in node
          ? {
              node: node.node,
              display: node,
              parent,
              index,
              clipped: clipToken(node.node, raw.screen, parent?.display?.node),
            }
          : { node, parent, index, clipped: undefined };
      if (parent?.display?.node.state.scrollable) {
        row.listContext = { list: parent, item: row };
      } else if (parent?.listContext) {
        row.listContext = parent.listContext;
      }
      rows.set(row.node.id, row);
      path[depth] = row;
    }
  }
  collect(pages ?? []);
  collect(roots);
  return rows;
}

function identity({ node }: Row) {
  const name = `${identifier(node.simpleName)} @${node.id}`;
  if (!("state" in node)) return `page ${name}`;
  return node.testId ? `${name} id=${identifier(node.testId)}` : name;
}

function addedLine(row: Row) {
  if (!row.display) {
    const root = "rootId" in row.node ? ` root=@${row.node.rootId}` : "";
    return identity(row) + root;
  }
  return nodeLine(row.display, undefined, false, row.clipped);
}

function blocker(node: RawNode) {
  const v = node.visibility;
  return v?.kind === "blocked" ? `blocked${v.inferred ? "?" : ""} by @${v.byId}` : "";
}

function changes(previous: Row, current: Row) {
  const old = previous.node;
  const { node } = current;
  const fields: string[] = [];
  if (!("state" in node) || !("state" in old)) {
    if ("state" in node || "state" in old) return fields;
    if (node.rootId !== old.rootId) fields.push(node.rootId ? `root=@${node.rootId}` : "root=null");
    for (const key of ["isContainer", "isPresented"] as const)
      if (node[key] !== old[key]) fields.push(`${key}=${node[key] ?? null}`);
    return fields;
  }
  if (old.testId && !node.testId) fields.push("id=null");
  const before = attributes(old);
  const after = attributes(node);
  for (const key of ["label", "hint", "actions"] as const)
    if (before[key] !== after[key]) fields.push(after[key] || `${key}=null`);
  if (node.role !== old.role) fields.push(`role=${node.role ? identifier(node.role) : "null"}`);
  const { state } = node;
  if (old.state.enabled !== state.enabled) fields.push(state.enabled ? "enabled" : "disabled");
  if (old.state.checked !== state.checked)
    fields.push(
      state.checked === undefined ? "checked=null" : state.checked ? "checked" : "unchecked",
    );
  for (const key of ["selected", "focused", "scrollable"] as const)
    if (Boolean(old.state[key]) !== Boolean(state[key]))
      fields.push(state[key] ? key : `${key}=false`);
  if (previous.clipped !== current.clipped) fields.push(current.clipped ?? "clipped=null");
  if (blocker(node) !== blocker(old)) fields.push(blocker(node) || "blocked=false");
  if (previous.display && current.display)
    appendCounters(fields, current.display.counters, previous.display.counters);
  if (node.value !== old.value) fields.push(`value=${JSON.stringify(node.value ?? null)}`);
  if (node.text !== old.text)
    fields.push(node.text === undefined ? "text=null" : JSON.stringify(node.text));
  return fields;
}

// Compare surviving siblings only. Inserting an item does not move its successors.
function siblingRanks(rows: Map<number, Row>, other: Map<number, Row>) {
  const ranks = new Map<number, number>();
  const counts = new Map<Row | undefined, number>();
  for (const [id, { parent }] of rows) {
    if (!other.has(id) || other.get(id)?.parent?.node.id !== parent?.node.id) continue;
    const rank = counts.get(parent) ?? 0;
    counts.set(parent, rank + 1);
    ranks.set(id, rank);
  }
  return ranks;
}

export function diffLines(previous: PixelTree, current: PixelTree): string[] {
  const before = indexTree(previous);
  const after = indexTree(current);
  const oldRanks = siblingRanks(before, after);
  const ranks = siblingRanks(after, before);
  const roots: DiffLine[] = [];
  const output = new Map<Row, DiffLine>();
  function context(row: Row, siblings?: DiffLine[]): DiffLine {
    let line = output.get(row);
    if (!line) {
      line = { text: identity(row), children: [] };
      output.set(row, line);
      siblings?.push(line);
    }
    return line;
  }

  function removalGroup({ listContext }: Row): DiffLine[] {
    if (!listContext) return roots;
    const { list, item } = listContext;
    const currentList = after.get(list.node.id);
    const group = currentList ? context(currentList) : context(list, roots);
    const currentItem = after.get(item.node.id);
    if (!currentItem) return group.children;

    // A moved item needs separate context for its former children.
    if (currentList && currentItem.parent === currentList) return context(currentItem).children;
    return context(item, group.children).children;
  }

  for (const [id, row] of before) {
    if (after.has(id) || (row.parent && !after.has(row.parent.node.id))) continue;
    removalGroup(row).push({ text: `- @${id}`, children: [] });
  }
  for (const [id, row] of after) {
    const old = before.get(id);
    const { parent } = row;
    if (!old) {
      const inherited = parent && !before.has(parent.node.id);
      if (parent && !inherited) context(parent);
      context(row).text = (inherited ? "" : "+ ") + addedLine(row);
    } else {
      const fields = changes(old, row);
      if (old.parent?.node.id !== parent?.node.id) {
        fields.push(parent ? `parent=@${parent.node.id}` : "parent=null", `index=${row.index}`);
      } else if (oldRanks.get(id) !== ranks.get(id)) {
        fields.push(`index=${row.index}`);
      }
      const name = identity(row);
      if (!fields.length && name === identity(old)) continue;
      context(row).text = ["~", name, ...fields].join(" ");
    }
    if (row.listContext) {
      context(row.listContext.list);
      context(row.listContext.item);
    }
  }
  const lines: string[] = [];
  const screen: string[] = [];
  for (const key of ["width", "height", "scale", "rotation", "hasWindowFocus"] as const) {
    if (previous.screen[key] !== current.screen[key])
      screen.push(`${key}=${current.screen[key] ?? null}`);
  }
  const oldOrigin = previous.screen.windowOrigin;
  const origin = current.screen.windowOrigin;
  if (oldOrigin?.x !== origin?.x || oldOrigin?.y !== origin?.y)
    screen.push(`windowOrigin=${origin ? `${origin.x},${origin.y}` : null}`);
  if (screen.length) lines.push(`~ screen ${screen.join(" ")}`);
  for (const row of after.values()) {
    const line = output.get(row);
    if (!line) continue;
    const { listContext, parent: directParent } = row;
    const owner =
      directParent && output.has(directParent)
        ? directParent
        : listContext?.item === row
          ? listContext.list
          : listContext?.item;
    const parent = owner && output.get(owner);
    (parent?.children ?? roots).push(line);
  }
  for (const { node, depth } of walkTree(roots)) lines.push("  ".repeat(depth) + node.text);
  return lines;
}
