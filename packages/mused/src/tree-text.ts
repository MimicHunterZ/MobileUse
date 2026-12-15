import type { PageNode, RawNode, UiGetTreeResult } from "@mimichunterz/mobileuse-protocol";
import {
  buildDisplayTree,
  type DisplayNode,
  gestureBinding,
  type TreeOptions,
} from "./tree-compression.ts";

function identifier(value: string): string {
  return /^[\w.-]+$/.test(value) ? value : JSON.stringify(value);
}

type Attributes = Record<"id" | "label" | "hint" | "actions", string>;

function attributes(node: RawNode): Attributes {
  return {
    id: node.testId ? `id=${identifier(node.testId)}` : "",
    label: node.label ? `label=${JSON.stringify(node.label)}` : "",
    hint: node.hint ? `hint=${JSON.stringify(node.hint)}` : "",
    actions: node.actions.join(" "),
  };
}

function tokens(fields: Attributes): string {
  return Object.values(fields).filter(Boolean).join(" ");
}

function* walk(
  roots: DisplayNode[],
  depth: number,
): Generator<{ display: DisplayNode; depth: number }> {
  for (const display of roots) {
    yield { display, depth };
    yield* walk(display.children, depth + 1);
  }
}

function analyze(roots: DisplayNode[]) {
  const groups = new Map<string, { sample: RawNode; count: number; fields: Attributes } | null>();
  let blocker: number | undefined;
  let blocked = 0;
  for (const {
    display: { node },
  } of walk(roots, 0)) {
    if (node.visibility?.kind === "blocked") {
      const id = node.visibility.byId;
      if (!blocked) blocker = id;
      else if (id !== blocker) blocker = undefined;
      blocked++;
    }
    const name = node.simpleName;
    const group = groups.get(name);
    if (group === null) continue;
    if (!group) {
      groups.set(name, { sample: node, count: 1, fields: attributes(node) });
      continue;
    }
    const { sample, fields } = group;
    if (node.className !== sample.className || node.origin !== sample.origin) {
      groups.set(name, null);
      continue;
    }
    group.count++;
    if (sample.testId !== node.testId) fields.id = "";
    if (sample.label !== node.label) fields.label = "";
    if (sample.hint !== node.hint) fields.hint = "";
    if (fields.actions !== node.actions.join(" ")) fields.actions = "";
  }
  const common = new Map<string, Attributes>();
  const declarations = ["common:"];
  let savings = -Buffer.byteLength("common:\n");
  for (const [name, group] of groups) {
    if (!group || group.count < 2) continue;
    const shared = tokens(group.fields);
    if (!shared) continue;
    const declaration = `  ${identifier(name)} ${shared}`;
    const saved =
      group.count * Buffer.byteLength(` ${shared}`) - Buffer.byteLength(`${declaration}\n`);
    if (saved <= 0) continue;
    common.set(name, group.fields);
    declarations.push(declaration);
    savings += saved;
  }
  if (savings <= 0) {
    declarations.length = 0;
    common.clear();
  }
  if (blocked > 1 && blocker !== undefined) declarations.push(`blocker: @${blocker}`);
  return { common, declarations, sharedBlocker: blocked > 1 && blocker !== undefined };
}

function nodeLine(
  display: DisplayNode,
  common: Attributes | undefined,
  sharedBlocker: boolean,
): string {
  const { node, children, counters } = display;
  const { simpleName, role, state, visibility } = node;
  const fields = attributes(node);
  if (common) {
    if (common.id) fields.id = "";
    if (common.label) fields.label = "";
    if (common.hint) fields.hint = "";
    if (common.actions) fields.actions = "";
  }
  const parts = [identifier(simpleName), `@${node.id}`, tokens(fields)];
  if (
    role &&
    role.toLowerCase() !== simpleName.toLowerCase() &&
    !(node.origin === "compose" && simpleName === `Compose.${role}`)
  ) {
    parts.push(`role=${identifier(role)}`);
  }
  if (!state.enabled) parts.push("disabled");
  if (state.checked !== undefined) parts.push(state.checked ? "checked" : "unchecked");
  if (state.selected) parts.push("selected");
  if (state.focused) parts.push("focused");
  if (state.scrollable) parts.push("scrollable");
  const gesture = gestureBinding(node);
  if (gesture) parts.push(`gesture=${gesture.tree.kind}`);
  if (visibility?.kind === "blocked") {
    parts.push(visibility.inferred ? "blocked?" : "blocked");
    if (!sharedBlocker) parts.push(`by @${visibility.byId}`);
  } else if (visibility?.kind === "hidden") parts.push("hidden");
  else if (visibility?.kind === "offscreen")
    parts.push(visibility.direction ? `offscreen ${visibility.direction}` : "offscreen");
  for (const key of [
    "hidden",
    "below",
    "above",
    "left",
    "right",
    "offscreen",
    "deeper",
    "collapsedNodes",
  ] as const) {
    const count = counters[key];
    if (count > 0) parts.push(`+${count} ${key === "collapsedNodes" ? "nodes" : key}`);
  }
  if (node.value && node.value !== node.text) parts.push(`value=${JSON.stringify(node.value)}`);
  if (node.text) parts.push(`${children.length ? "text=" : ""}${JSON.stringify(node.text)}`);
  return parts.filter(Boolean).join(" ");
}

function appendPages(lines: string[], pages: PageNode[], indent: string): void {
  for (const page of pages) {
    const root = page.rootId === undefined ? "" : ` root=@${page.rootId}`;
    lines.push(`${indent}${identifier(page.simpleName)} @${page.id}${root}`);
    if (page.children) appendPages(lines, page.children, `${indent}  `);
  }
}

export function serializeTreeText(
  snapshotId: string,
  raw: UiGetTreeResult,
  options: TreeOptions & { snapshotPath?: string } = {},
): string {
  const roots = buildDisplayTree(raw, options);
  const { common, declarations, sharedBlocker } = analyze(roots);
  const lines = [`snapshotId: ${identifier(snapshotId)}`];
  if (options.snapshotPath)
    lines.push(
      `snapshotPath: ${/[\r\n]/.test(options.snapshotPath) ? JSON.stringify(options.snapshotPath) : options.snapshotPath}`,
    );
  if (raw.screen.hasWindowFocus === false) lines.push("hasWindowFocus: false");
  if (!options.explicitRoot && raw.pages?.length) {
    lines.push("pages:");
    appendPages(lines, raw.pages, "  ");
  }
  if (raw.truncated) lines.push("truncated: true");
  lines.push(...declarations, roots.length ? "tree:" : "tree: []");
  for (const { display, depth } of walk(roots, 0)) {
    lines.push(
      "  ".repeat(depth) + nodeLine(display, common.get(display.node.simpleName), sharedBlocker),
    );
  }
  return `${lines.join("\n")}\n`;
}
