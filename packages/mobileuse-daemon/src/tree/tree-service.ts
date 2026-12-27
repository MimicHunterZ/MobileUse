import type {
  NodeVisibility,
  PageNode,
  TreeCounters as ProtocolTreeCounters,
  RawNode,
  ScreenInfo,
} from "@mimichunterz/mobileuse-protocol";
import { Document, Pair, Scalar, YAMLMap, YAMLSeq } from "yaml";
import { actionTokens } from "./tree-actions.ts";
import { clipToken } from "./tree-clip.ts";
import {
  buildDisplay,
  counterKeys,
  counterName,
  type DisplayNode,
  type TreeCounters,
  type TreeOptions,
} from "./tree-compression.ts";
import { appendCounters } from "./tree-text.ts";
import type { PixelTree } from "./tree-units.ts";
import { mapTree, walkTree } from "./tree-walk.ts";

export { buildDisplayTree, type DisplayNode } from "./tree-compression.ts";

export { serializeTreeText } from "./tree-text.ts";

const MAX_TEXT_CHARS = 160;

export function truncateText(raw: string, limit = MAX_TEXT_CHARS): string {
  const chars = Array.from(raw);
  if (chars.length <= limit) {
    return raw;
  }
  return `${chars.slice(0, limit).join("")}…(len=${chars.length})`;
}

/** The scalar shown after the colon: visible text, else value. label/hint/testId never qualify. */
function getDisplayText(node: RawNode): string | undefined {
  return node.text || node.value || undefined;
}

function quoteMetaValue(value: string): string {
  return JSON.stringify(truncateText(value));
}

export function formatVisibilityMeta(
  visibility: NodeVisibility,
  collapsedBlocked: boolean,
): string | null {
  switch (visibility.kind) {
    case "hidden":
      return "hidden";
    case "offscreen":
      return visibility.direction ? `offscreen(${visibility.direction})` : "offscreen";
    case "blocked": {
      const prefix = visibility.inferred ? "blocked?" : "blocked";
      if (collapsedBlocked) {
        return `${prefix} by @${visibility.byId}`;
      }
      return `${prefix} by @${visibility.byId} (${visibility.byName})`;
    }
  }
}

function formatNodeKey(
  display: DisplayNode,
  full: boolean,
  hasChildren: boolean,
  clipped?: string,
): string {
  const { node, counters, collapsedBlocked } = display;
  const meta: string[] = [];

  if (node.role && node.role.toLowerCase() !== node.simpleName.toLowerCase()) {
    meta.push(`role=${node.role}`);
  }
  if (node.testId) meta.push(`id=${quoteMetaValue(node.testId)}`);
  if (node.label) meta.push(`label=${quoteMetaValue(node.label)}`);
  if (node.hint) meta.push(`hint=${quoteMetaValue(node.hint)}`);
  const displayText = getDisplayText(node);
  if (hasChildren && displayText !== undefined) meta.push(`text=${quoteMetaValue(displayText)}`);
  if (!node.state.enabled) meta.push("disabled");
  if (node.state.checked === true) meta.push("checked");
  if (node.state.checked === false) meta.push("unchecked");
  if (node.state.selected) meta.push("selected");
  if (node.state.focused) meta.push("focused");
  if (full && node.visibility && node.visibility.kind !== "blocked") {
    const vis = formatVisibilityMeta(node.visibility, false);
    if (vis) meta.push(vis);
  }

  if (clipped) meta.push(clipped);

  for (const action of actionTokens(node)) meta.push(action);
  if (node.visibility?.kind === "blocked") {
    const vis = formatVisibilityMeta(node.visibility, collapsedBlocked);
    if (vis) meta.push(vis);
  }

  if (counters.folded > 0) meta.push(`+${counters.folded} folded`);
  appendCounters(meta, counters, undefined);

  const base = `${node.simpleName} @${node.id}`;
  return meta.length > 0 ? `${base} [${meta.join(", ")}]` : base;
}

const yamlOptions = { lineWidth: 0, doubleQuotedAsJSON: true };

function serializeYamlRows<T extends { children?: T[] }>(
  field: "tree" | "pages",
  roots: T[],
  format: (node: T, hasChildren: boolean, parent?: T) => { key: string; text: string | undefined },
): string {
  if (!roots.length) return `${field}: []\n`;
  const lines = [`${field}:\n`];
  // Serialize one row at a time so YAML recursion does not grow with hierarchy depth.
  for (const { node, depth, parent } of walkTree(roots)) {
    const indent = " ".repeat(2 + depth * 4);
    const hasChildren = Boolean(node.children?.length);
    const { key, text } = format(node, hasChildren, parent);
    const row = new YAMLSeq();
    if (hasChildren || text !== undefined) {
      const value = new Scalar(text === undefined ? null : truncateText(text));
      if (text !== undefined) value.type = Scalar.QUOTE_DOUBLE;
      const map = new YAMLMap();
      map.add(new Pair(key, value));
      row.add(map);
    } else {
      row.add(new Scalar(key));
    }
    const yaml = new Document(row).toString({
      ...yamlOptions,
      nullStr: "",
      blockQuote: field === "pages",
    });
    lines.push(indent, yaml.replace(/\n(?=.)/g, `\n${indent}`));
  }
  return lines.join("");
}

/**
 * Serializes a tree snapshot into strictly valid raw YAML 1.2 (no app header, no coordinates).
 */
export function serializeTreeYaml(
  snapshotId: string,
  raw: PixelTree,
  options: TreeOptions & { snapshotPath?: string } = {},
): string {
  const full = Boolean(options.full);
  const { roots: displayRoots, pages } = buildDisplay(raw, options);

  const rootMap = new YAMLMap();
  rootMap.add(new Pair("snapshotId", snapshotId));
  if (options.snapshotPath) rootMap.add(new Pair("snapshotPath", options.snapshotPath));
  if (raw.screen.hasWindowFocus === false) rootMap.add(new Pair("hasWindowFocus", false));
  let yaml = new Document(rootMap).toString(yamlOptions);
  if (pages) {
    yaml += serializeYamlRows("pages", pages, (page) => ({
      text: undefined,
      key:
        page.rootId === undefined
          ? `${page.simpleName} @${page.id}`
          : `${page.simpleName} @${page.id} [root=@${page.rootId}]`,
    }));
  }
  if (raw.truncated) yaml += "truncated: true\n";
  return (
    yaml +
    serializeYamlRows("tree", displayRoots, (display, hasChildren, parent) => ({
      key: formatNodeKey(
        display,
        full,
        hasChildren,
        clipToken(display.node, raw.screen, parent?.node),
      ),
      text: hasChildren || display.collapsedBlocked ? undefined : getDisplayText(display.node),
    }))
  );
}

export interface JsonTreeNode extends Omit<RawNode, "children"> {
  children?: JsonTreeNode[];
}

function toProtocolCounters(counters: TreeCounters): ProtocolTreeCounters | undefined {
  let out: ProtocolTreeCounters | undefined;
  for (const key of counterKeys) {
    if (counters[key] <= 0) continue;
    out ??= {};
    out[counterName(key)] = counters[key];
  }
  return out;
}

export function serializeTreeJson(
  snapshotId: string,
  raw: PixelTree,
  options: TreeOptions = {},
): {
  snapshotId: string;
  screen: ScreenInfo;
  pages?: PageNode[];
  tree: JsonTreeNode[];
  counters?: Record<string, ProtocolTreeCounters>;
  truncated?: boolean;
} {
  const { roots, pages } =
    options.full && options.depth === undefined
      ? { roots: raw.roots, pages: options.explicitRoot ? undefined : raw.pages }
      : buildDisplay(raw, options);
  const counters: Record<string, ProtocolTreeCounters> = {};
  const tree = mapTree<DisplayNode | RawNode, JsonTreeNode>(roots, (row) => {
    if ("node" in row) {
      const counts = toProtocolCounters(row.counters);
      if (counts) counters[`@${row.node.id}`] = counts;
    }
    const { children: _ignored, ...rest } = "node" in row ? row.node : row;
    return { ...rest, bounds: { ...rest.bounds } };
  });
  return {
    snapshotId,
    screen: { ...raw.screen },
    ...(pages?.length ? { pages } : {}),
    tree,
    ...(Object.keys(counters).length > 0 ? { counters } : {}),
    ...(raw.truncated ? { truncated: true } : {}),
  };
}
