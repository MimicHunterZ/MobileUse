import type {
  NodeVisibility,
  PageNode,
  TreeCounters as ProtocolTreeCounters,
  RawNode,
  Rect,
  ScreenInfo,
  UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { Document, Pair, Scalar, YAMLMap, YAMLSeq } from "yaml";

const MAX_TEXT_CHARS = 160;
const MAX_SNAPSHOTS_PER_APP = 20;

export interface TreeSnapshot {
  snapshotId: string;
  rootId?: number;
  capturedAt: number;
  raw: UiGetTreeResult;
}

export class SnapshotStore {
  private readonly perApp = new Map<string, { seq: number; items: TreeSnapshot[] }>();

  public save(appKey: string, raw: UiGetTreeResult, rootId?: number): TreeSnapshot {
    let bucket = this.perApp.get(appKey);
    if (!bucket) {
      bucket = { seq: 0, items: [] };
      this.perApp.set(appKey, bucket);
    }
    bucket.seq += 1;
    const snapshotId = `snap_${String(bucket.seq).padStart(2, "0")}`;
    const snap: TreeSnapshot = {
      snapshotId,
      ...(rootId !== undefined ? { rootId } : {}),
      capturedAt: Date.now(),
      raw,
    };
    bucket.items.push(snap);
    if (bucket.items.length > MAX_SNAPSHOTS_PER_APP) {
      bucket.items.shift();
    }
    return snap;
  }

  public get(appKey: string, snapshotId: string): TreeSnapshot | undefined {
    return this.perApp.get(appKey)?.items.find((s) => s.snapshotId === snapshotId);
  }

  public clearApp(appKey: string): void {
    this.perApp.delete(appKey);
  }
}

interface TreeCounters {
  folded: number;
  hidden: number;
  below: number;
  above: number;
  left: number;
  right: number;
  offscreen: number;
  deeper: number;
  collapsedNodes: number;
}

function emptyCounters(): TreeCounters {
  return {
    folded: 0,
    hidden: 0,
    below: 0,
    above: 0,
    left: 0,
    right: 0,
    offscreen: 0,
    deeper: 0,
    collapsedNodes: 0,
  };
}

function mergeCounters(target: TreeCounters, source: TreeCounters): void {
  target.folded += source.folded;
  target.hidden += source.hidden;
  target.below += source.below;
  target.above += source.above;
  target.left += source.left;
  target.right += source.right;
  target.offscreen += source.offscreen;
  target.deeper += source.deeper;
  target.collapsedNodes += source.collapsedNodes;
}

export interface DisplayNode {
  node: RawNode;
  counters: TreeCounters;
  collapsedBlocked: boolean;
  children: DisplayNode[];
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

function isStructuralNode(
  node: RawNode,
  isRoot: boolean,
  parentOrigin: string | undefined,
): boolean {
  if (isRoot) return true;
  if (node.state.scrollable) return true;
  if (parentOrigin !== undefined && node.origin !== parentOrigin) return true;
  const roleLower = node.role?.toLowerCase();
  if (roleLower === "dialog" || roleLower === "tab" || roleLower === "tablist") {
    return true;
  }
  if (/(Dialog|Popup|TabLayout|TabBar|WebView)/.test(node.simpleName)) {
    return true;
  }
  return false;
}

function collectPageAnchorIds(pages?: readonly PageNode[], into = new Set<number>()): Set<number> {
  if (!pages) return into;
  for (const page of pages) {
    if (page.rootId !== undefined) into.add(page.rootId);
    if (page.children) collectPageAnchorIds(page.children, into);
  }
  return into;
}

function shouldKeepNode(
  node: RawNode,
  isRoot: boolean,
  parentOrigin: string | undefined,
  pageAnchorIds: ReadonlySet<number>,
): boolean {
  if (isRoot) return true;
  if (pageAnchorIds.has(node.id)) return true;
  if (node.actions.length > 0) return true;
  if (getDisplayText(node) !== undefined) return true;
  if (node.label !== undefined && node.label.length > 0) return true;
  if (node.hint !== undefined && node.hint.length > 0) return true;
  if (isStructuralNode(node, isRoot, parentOrigin)) return true;
  if (node.visibility?.kind === "blocked") return true;
  return false;
}

function countVisibleSubtreeNodes(node: RawNode): number {
  let count = 0;
  for (const child of node.children ?? []) {
    const vis = child.visibility?.kind;
    if (vis === "hidden" || vis === "offscreen") continue;
    count += 1 + countVisibleSubtreeNodes(child);
  }
  return count;
}

function countDisplaySubtree(nodes: readonly DisplayNode[]): number {
  let total = 0;
  for (const item of nodes) {
    total += 1 + countDisplaySubtree(item.children);
  }
  return total;
}

interface ReduceOutcome {
  kept: DisplayNode[];
  counters: TreeCounters;
}

function reduceNode(
  node: RawNode,
  isRoot: boolean,
  isExplicitRoot: boolean,
  parentScrollable: boolean,
  parentOrigin: string | undefined,
  full: boolean,
  pageAnchorIds: ReadonlySet<number>,
): ReduceOutcome {
  const counters = emptyCounters();

  if (full) {
    const children: DisplayNode[] = [];
    for (const child of node.children ?? []) {
      const sub = reduceNode(
        child,
        false,
        false,
        Boolean(node.state.scrollable),
        node.origin,
        true,
        pageAnchorIds,
      );
      children.push(...sub.kept);
    }
    return {
      kept: [{ node, counters, collapsedBlocked: false, children }],
      counters: emptyCounters(),
    };
  }

  // Rule 1: Explicit @ref root is always retained even if hidden or pure layout.
  if (!isExplicitRoot) {
    // Rule 2: Discard hidden nodes.
    if (node.visibility?.kind === "hidden") {
      counters.hidden += 1;
      return { kept: [], counters };
    }

    // Rule 3: Discard offscreen nodes.
    if (node.visibility?.kind === "offscreen") {
      if (parentScrollable && node.visibility.direction) {
        counters[node.visibility.direction] += 1;
      } else {
        counters.offscreen += 1;
      }
      return { kept: [], counters };
    }
  }

  // Rule 4: Whole-layer blocked modal collapse (window root or container marked blocked with children).
  if (
    !isExplicitRoot &&
    node.visibility?.kind === "blocked" &&
    (node.children?.length ?? 0) > 0 &&
    (isRoot || node.actions.length === 0)
  ) {
    const collapsedCount = countVisibleSubtreeNodes(node);
    const nodeCounters = emptyCounters();
    nodeCounters.collapsedNodes = collapsedCount;
    return {
      kept: [{ node, counters: nodeCounters, collapsedBlocked: true, children: [] }],
      counters: emptyCounters(),
    };
  }

  // Post-order traverse children first.
  const keptChildren: DisplayNode[] = [];
  const childCounters = emptyCounters();
  const inScrollable = parentScrollable || Boolean(node.state.scrollable);

  for (const child of node.children ?? []) {
    const sub = reduceNode(child, false, false, inScrollable, node.origin, false, pageAnchorIds);
    keptChildren.push(...sub.kept);
    mergeCounters(childCounters, sub.counters);
  }

  // Rule 5: Keep if explicit root or meets keep criteria.
  if (isExplicitRoot || shouldKeepNode(node, isRoot, parentOrigin, pageAnchorIds)) {
    return {
      kept: [{ node, counters: childCounters, collapsedBlocked: false, children: keptChildren }],
      counters: emptyCounters(),
    };
  }

  // Rule 6: Fold pure layout wrapper, lifting kept children & accumulating folded count.
  childCounters.folded += 1;
  return {
    kept: keptChildren,
    counters: childCounters,
  };
}

function applyDepthLimit(
  nodes: DisplayNode[],
  currentDepth: number,
  maxDepth: number,
): DisplayNode[] {
  return nodes.map((item) => {
    if (currentDepth >= maxDepth) {
      const dropped = countDisplaySubtree(item.children);
      if (dropped > 0) {
        return {
          ...item,
          counters: { ...item.counters, deeper: item.counters.deeper + dropped },
          children: [],
        };
      }
      return { ...item, children: [] };
    }
    return {
      ...item,
      children: applyDepthLimit(item.children, currentDepth + 1, maxDepth),
    };
  });
}

export function buildDisplayTree(
  raw: UiGetTreeResult,
  options: { full?: boolean; depth?: number; explicitRoot?: boolean } = {},
): DisplayNode[] {
  const full = Boolean(options.full);
  const explicitRoot = Boolean(options.explicitRoot);
  const pageAnchorIds = collectPageAnchorIds(raw.pages);
  let result: DisplayNode[] = [];

  for (const root of raw.roots) {
    const reduced = reduceNode(root, true, explicitRoot, false, undefined, full, pageAnchorIds);
    result.push(...reduced.kept);
  }

  if (options.depth !== undefined) {
    result = applyDepthLimit(result, 1, options.depth);
  }

  return result;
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
  if (node.state.checked) meta.push("checked");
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

function buildYamlNode(display: DisplayNode, full: boolean): YAMLMap | Scalar {
  const hasChildren = display.children.length > 0;
  const key = formatNodeKey(display, full, hasChildren);

  if (hasChildren) {
    const seq = new YAMLSeq();
    for (const child of display.children) {
      seq.add(buildYamlNode(child, full));
    }
    const map = new YAMLMap();
    map.add(new Pair(key, seq));
    return map;
  }

  const text = getDisplayText(display.node);
  if (text !== undefined && !display.collapsedBlocked) {
    const val = new Scalar(truncateText(text));
    val.type = Scalar.QUOTE_DOUBLE;
    const map = new YAMLMap();
    map.add(new Pair(key, val));
    return map;
  }

  return new Scalar(key);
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
  options: { full?: boolean; depth?: number; explicitRoot?: boolean } = {},
): string {
  const full = Boolean(options.full);
  const displayRoots = buildDisplayTree(raw, options);

  const rootMap = new YAMLMap();
  rootMap.add(new Pair("snapshotId", snapshotId));
  if (raw.pages && raw.pages.length > 0) {
    const pageSeq = new YAMLSeq();
    for (const page of raw.pages) {
      pageSeq.add(buildYamlPageNode(page));
    }
    rootMap.add(new Pair("pages", pageSeq));
  }
  if (raw.truncated) {
    rootMap.add(new Pair("truncated", true));
  }
  const seq = new YAMLSeq();
  for (const item of displayRoots) {
    seq.add(buildYamlNode(item, full));
  }
  rootMap.add(new Pair("tree", seq));

  const doc = new Document(rootMap);
  return doc.toString({ lineWidth: 0, doubleQuotedAsJSON: true });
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
  options: { full?: boolean; depth?: number; explicitRoot?: boolean } = {},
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
    ...(raw.pages && raw.pages.length > 0 ? { pages: raw.pages } : {}),
    tree: displayRoots.map((r) => toJsonTreeNode(r, raw.screen)),
    ...(Object.keys(counters).length > 0 ? { counters } : {}),
    ...(raw.truncated ? { truncated: true } : {}),
  };
}
