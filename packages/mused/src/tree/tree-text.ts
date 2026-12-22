import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { actionTokens } from "./tree-actions.ts";
import { clipToken } from "./tree-clip.ts";
import { buildDisplay, type DisplayNode, type TreeOptions } from "./tree-compression.ts";
import type { PixelTree } from "./tree-units.ts";
import { walkTree } from "./tree-walk.ts";

export function identifier(value: string): string {
  return /^[\w.-]+$/.test(value) ? value : JSON.stringify(value);
}

type Attributes = Record<"id" | "label" | "hint" | "actions", string>;

export function attributes(node: RawNode): Attributes {
  return {
    id: node.testId ? `id=${identifier(node.testId)}` : "",
    label: node.label ? `label=${JSON.stringify(node.label)}` : "",
    hint: node.hint ? `hint=${JSON.stringify(node.hint)}` : "",
    actions: actionTokens(node).join(" "),
  };
}

function tokens(fields: Attributes): string {
  return Object.values(fields).filter(Boolean).join(" ");
}

function analyze(roots: DisplayNode[]) {
  const groups = new Map<string, { sample: RawNode; count: number; fields: Attributes } | null>();
  let blocker: number | undefined;
  let blocked = 0;
  for (const {
    node: { node },
  } of walkTree(roots)) {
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
    if (fields.actions !== actionTokens(node).join(" ")) fields.actions = "";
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

export function appendCounters(
  parts: string[],
  counters: DisplayNode["counters"],
  previous: DisplayNode["counters"] | undefined,
) {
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
    if (count === (previous?.[key] ?? 0)) continue;
    const name = key === "collapsedNodes" ? "nodes" : key;
    parts.push(count ? `+${count} ${name}` : `${name}=0`);
  }
}

export function nodeLine(
  display: DisplayNode,
  common: Attributes | undefined,
  sharedBlocker: boolean,
  clipped?: string,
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
  if (clipped) parts.push(clipped);
  if (visibility?.kind === "blocked") {
    parts.push(visibility.inferred ? "blocked?" : "blocked");
    if (!sharedBlocker) parts.push(`by @${visibility.byId}`);
  } else if (visibility?.kind === "hidden") parts.push("hidden");
  else if (visibility?.kind === "offscreen")
    parts.push(visibility.direction ? `offscreen ${visibility.direction}` : "offscreen");
  appendCounters(parts, counters, undefined);
  if (node.value && node.value !== node.text) parts.push(`value=${JSON.stringify(node.value)}`);
  if (node.text) parts.push(`${children.length ? "text=" : ""}${JSON.stringify(node.text)}`);
  return parts.filter(Boolean).join(" ");
}

export function snapshotLines(snapshotId: string, snapshotPath: string | undefined) {
  const lines = [`snapshotId: ${identifier(snapshotId)}`];
  if (snapshotPath)
    lines.push(
      `snapshotPath: ${/[\r\n]/.test(snapshotPath) ? JSON.stringify(snapshotPath) : snapshotPath}`,
    );
  return lines;
}

export function serializeTreeText(
  snapshotId: string,
  raw: PixelTree,
  options: TreeOptions & { snapshotPath?: string } = {},
): string {
  const { roots, pages } = buildDisplay(raw, options);
  const { common, declarations, sharedBlocker } = analyze(roots);
  const lines = snapshotLines(snapshotId, options.snapshotPath);
  if (raw.screen.hasWindowFocus === false) lines.push("hasWindowFocus: false");
  if (pages) {
    lines.push("pages:");
    for (const { node: page, depth } of walkTree(pages)) {
      const root = page.rootId === undefined ? "" : ` root=@${page.rootId}`;
      lines.push(`${"  ".repeat(depth + 1)}${identifier(page.simpleName)} @${page.id}${root}`);
    }
  }
  if (raw.truncated) lines.push("truncated: true");
  lines.push(...declarations, roots.length ? "tree:" : "tree: []");
  for (const { node: display, depth, parent } of walkTree(roots)) {
    lines.push(
      "  ".repeat(depth) +
        nodeLine(
          display,
          common.get(display.node.simpleName),
          sharedBlocker,
          clipToken(display.node, raw.screen, parent?.node),
        ),
    );
  }
  return `${lines.join("\n")}\n`;
}
