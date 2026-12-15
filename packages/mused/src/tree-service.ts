import type {
  GestureTree,
  NodeVisibility,
  PageNode,
  TreeCounters as ProtocolTreeCounters,
  RawNode,
  Rect,
  ScreenInfo,
  UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { Document, Pair, Scalar, YAMLMap, YAMLSeq } from "yaml";

import {
  buildDisplayTree,
  type DisplayNode,
  gestureBinding,
  type TreeCounters,
  type TreeOptions,
} from "./tree-compression.ts";

export { buildDisplayTree, type DisplayNode } from "./tree-compression.ts";

export { serializeTreeText } from "./tree-text.ts";

const MAX_TEXT_CHARS = 160;
export interface TreeSnapshot {
  snapshotId: string;
  snapshotPath: string;
  raw: UiGetTreeResult;
}

function lookup<T extends { id: number; children?: T[] }>(nodes: T[], id: number): T | undefined {
  for (const node of nodes) {
    if (node.id === id) return node;
    if (node.children) {
      const found = lookup(node.children, id);
      if (found) return found;
    }
  }
}

export function subtree(raw: UiGetTreeResult, ref: number): UiGetTreeResult {
  const page = raw.pages && lookup(raw.pages, ref);
  const id = page ? page.rootId : ref;
  const root = id !== undefined && lookup(raw.roots, id);
  if (!root)
    throw new RpcProtocolError("NOT_FOUND", `No node for @${ref}`, {
      kind: "node",
      ref: `@${ref}`,
    });
  return { ...raw, roots: [root] };
}

export function truncateText(raw: string, limit = MAX_TEXT_CHARS): string {
  const chars = Array.from(raw);
  if (chars.length <= limit) {
    return raw;
  }
  return `${chars.slice(0, limit).join("")}…(len=${chars.length})`;
}

/** The scalar shown after the colon: visible text, else value. label/hint/testId never qualify. */
function getDisplayText(node: RawNode): string | undefined {
  for (const candidate of [node.text, node.value]) {
    if (candidate !== undefined && candidate.length > 0) {
      return candidate;
    }
  }
  return undefined;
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

function formatNodeKey(display: DisplayNode, full: boolean, hasChildren: boolean): string {
  const { node, counters, collapsedBlocked } = display;
  const meta: string[] = [];

  // 1. role
  if (node.role && node.role.toLowerCase() !== node.simpleName.toLowerCase()) {
    meta.push(`role=${node.role}`);
  }

  // 2. testId
  if (node.testId && node.testId.length > 0) {
    meta.push(`id=${quoteMetaValue(node.testId)}`);
  }

  // 3. label (accessibility text that differs from the visible text)
  if (node.label && node.label.length > 0) {
    meta.push(`label=${quoteMetaValue(node.label)}`);
  }

  // 4. hint
  if (node.hint && node.hint.length > 0) {
    meta.push(`hint=${quoteMetaValue(node.hint)}`);
  }

  // 5. text on container with children
  const displayText = getDisplayText(node);
  if (hasChildren && displayText !== undefined) {
    meta.push(`text=${quoteMetaValue(displayText)}`);
  }

  // 6. state labels
  if (!node.state.enabled) meta.push("disabled");
  if (node.state.checked === true) meta.push("checked");
  if (node.state.checked === false) meta.push("unchecked");
  if (node.state.selected) meta.push("selected");
  if (node.state.focused) meta.push("focused");
  if (full && node.visibility && node.visibility.kind !== "blocked") {
    const vis = formatVisibilityMeta(node.visibility, false);
    if (vis) meta.push(vis);
  }

  // 7. actions
  for (const action of node.actions) {
    meta.push(action);
  }

  // 8. blocked visibility
  if (node.visibility?.kind === "blocked") {
    const vis = formatVisibilityMeta(node.visibility, collapsedBlocked);
    if (vis) meta.push(vis);
  }

  // 9. counters in fixed order
  if (counters.folded > 0) meta.push(`+${counters.folded} folded`);
  if (counters.hidden > 0) meta.push(`+${counters.hidden} hidden`);
  if (counters.below > 0) meta.push(`+${counters.below} below`);
  if (counters.above > 0) meta.push(`+${counters.above} above`);
  if (counters.left > 0) meta.push(`+${counters.left} left`);
  if (counters.right > 0) meta.push(`+${counters.right} right`);
  if (counters.offscreen > 0) meta.push(`+${counters.offscreen} offscreen`);
  if (counters.deeper > 0) meta.push(`+${counters.deeper} deeper`);
  if (counters.collapsedNodes > 0) meta.push(`+${counters.collapsedNodes} nodes`);

  const base = `${node.simpleName} @${node.id}`;
  return meta.length > 0 ? `${base} [${meta.join(", ")}]` : base;
}

const yamlOptions = { lineWidth: 0, doubleQuotedAsJSON: true };

function serializeYamlTree(roots: DisplayNode[], full: boolean): string {
  if (!roots.length) return "tree: []\n";
  const lines = ["tree:\n"];
  const pending = roots.map((display) => ({ display, indent: "  " })).reverse();
  // Serialize one row at a time so YAML recursion does not grow with Element depth.
  for (let item = pending.pop(); item; item = pending.pop()) {
    const { display, indent } = item;
    const hasChildren = display.children.length > 0;
    const key = formatNodeKey(display, full, hasChildren);
    const text = hasChildren || display.collapsedBlocked ? undefined : getDisplayText(display.node);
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
    const yaml = new Document(row).toString({ ...yamlOptions, nullStr: "", blockQuote: false });
    lines.push(indent, yaml.replace(/\n(?=.)/g, `\n${indent}`));
    for (const child of display.children.toReversed()) {
      pending.push({ display: child, indent: `${indent}    ` });
    }
  }
  return lines.join("");
}

function buildYamlPageNode(page: PageNode): YAMLMap | Scalar {
  const key =
    page.rootId !== undefined
      ? `${page.simpleName} @${page.id} [root=@${page.rootId}]`
      : `${page.simpleName} @${page.id}`;
  if (page.children && page.children.length > 0) {
    const seq = new YAMLSeq();
    for (const child of page.children) {
      seq.add(buildYamlPageNode(child));
    }
    const map = new YAMLMap();
    map.add(new Pair(key, seq));
    return map;
  }
  return new Scalar(key);
}

/**
 * Serializes a tree snapshot into strictly valid raw YAML 1.2 (no app header, no coordinates).
 */
export function serializeTreeYaml(
  snapshotId: string,
  raw: UiGetTreeResult,
  options: TreeOptions & { snapshotPath?: string } = {},
): string {
  const full = Boolean(options.full);
  const displayRoots = buildDisplayTree(raw, options);

  const rootMap = new YAMLMap();
  rootMap.add(new Pair("snapshotId", snapshotId));
  if (options.snapshotPath) rootMap.add(new Pair("snapshotPath", options.snapshotPath));
  if (raw.screen.hasWindowFocus === false) rootMap.add(new Pair("hasWindowFocus", false));
  if (!options.explicitRoot && raw.pages && raw.pages.length > 0) {
    const pageSeq = new YAMLSeq();
    for (const page of raw.pages) {
      pageSeq.add(buildYamlPageNode(page));
    }
    rootMap.add(new Pair("pages", pageSeq));
  }
  if (raw.truncated) {
    rootMap.add(new Pair("truncated", true));
  }
  return new Document(rootMap).toString(yamlOptions) + serializeYamlTree(displayRoots, full);
}

function scaleRectToPixels(rect: Rect, screen: ScreenInfo): Rect {
  if (screen.unit === "px") {
    return { ...rect };
  }
  const s = screen.scale;
  return {
    x: Math.round(rect.x * s),
    y: Math.round(rect.y * s),
    width: Math.round(rect.width * s),
    height: Math.round(rect.height * s),
  };
}

function scaleGesture(tree: GestureTree, scale: number): GestureTree {
  switch (tree.kind) {
    case "drag":
      return { ...tree, minimumDistance: tree.minimumDistance * scale };
    case "longPress":
      return { ...tree, maximumDistance: tree.maximumDistance * scale };
    case "exclusive":
    case "sequence":
    case "simultaneous":
      return {
        ...tree,
        children: [scaleGesture(tree.children[0], scale), scaleGesture(tree.children[1], scale)],
      };
    default:
      return tree;
  }
}

export interface JsonTreeNode extends Omit<RawNode, "children"> {
  children?: JsonTreeNode[];
}

function toProtocolCounters(counters: TreeCounters): ProtocolTreeCounters | undefined {
  const out: ProtocolTreeCounters = {};
  const { collapsedNodes, ...rest } = counters;
  for (const [key, value] of Object.entries(rest) as [keyof typeof rest, number][]) {
    if (value > 0) out[key] = value;
  }
  if (collapsedNodes > 0) out.nodes = collapsedNodes;
  return Object.keys(out).length > 0 ? out : undefined;
}

function collectCounters(
  nodes: readonly DisplayNode[],
  into: Record<string, ProtocolTreeCounters>,
): void {
  for (const item of nodes) {
    const counters = toProtocolCounters(item.counters);
    if (counters) into[`@${item.node.id}`] = counters;
    collectCounters(item.children, into);
  }
}

function toJsonTreeNode(display: DisplayNode, screen: ScreenInfo): JsonTreeNode {
  const { children: _ignored, ...rest } = display.node;
  const out: JsonTreeNode = {
    ...rest,
    bounds: scaleRectToPixels(display.node.bounds, screen),
  };
  if (screen.unit === "pt" && out.ext) {
    const { occlusion, hitPath } = out.ext;
    const gesture = gestureBinding(out);
    if (occlusion || hitPath || gesture) out.ext = { ...out.ext };
    if (occlusion) {
      out.ext.occlusion = {
        ...occlusion,
        tested: scaleRectToPixels(occlusion.tested, screen),
        remaining: occlusion.remaining.map((rect) => scaleRectToPixels(rect, screen)),
      };
    }
    if (hitPath) {
      out.ext.hitPath = {
        ...hitPath,
        clip: scaleRectToPixels(hitPath.clip, screen),
        elements: hitPath.elements.map(({ verb, coords }) => ({
          verb,
          coords: coords.map((n) => n * screen.scale),
        })),
      };
    }
    if (gesture) out.ext.gesture = { ...gesture, tree: scaleGesture(gesture.tree, screen.scale) };
  }
  if (display.children.length > 0) {
    out.children = display.children.map((c) => toJsonTreeNode(c, screen));
  }
  return out;
}

function scaleScreenToPixels(screen: ScreenInfo): ScreenInfo {
  if (screen.unit === "px") {
    return { ...screen };
  }
  const scale = screen.scale;
  return {
    ...screen,
    width: Math.round(screen.width * scale),
    height: Math.round(screen.height * scale),
    unit: "px",
    ...(screen.windowOrigin
      ? {
          windowOrigin: {
            x: Math.round(screen.windowOrigin.x * scale),
            y: Math.round(screen.windowOrigin.y * scale),
          },
        }
      : {}),
  };
}

export function serializeTreeJson(
  snapshotId: string,
  raw: UiGetTreeResult,
  options: TreeOptions = {},
): {
  snapshotId: string;
  screen: ScreenInfo;
  pages?: PageNode[];
  tree: JsonTreeNode[];
  counters?: Record<string, ProtocolTreeCounters>;
  truncated?: boolean;
} {
  const displayRoots = buildDisplayTree(raw, options);
  const counters: Record<string, ProtocolTreeCounters> = {};
  collectCounters(displayRoots, counters);
  return {
    snapshotId,
    screen: scaleScreenToPixels(raw.screen),
    ...(!options.explicitRoot && raw.pages && raw.pages.length > 0 ? { pages: raw.pages } : {}),
    tree: displayRoots.map((r) => toJsonTreeNode(r, raw.screen)),
    ...(Object.keys(counters).length > 0 ? { counters } : {}),
    ...(raw.truncated ? { truncated: true } : {}),
  };
}
