import {
  type ActionParams,
  ActionParamsSchema,
  checkSchema,
  type GestureTree,
  gestureBinding,
  type RawNode,
  type Rect,
  type ScreenInfo,
  type UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { mapTree } from "./tree-walk.ts";

export function isNativeIosNode({ origin }: RawNode) {
  return origin === "uikit" || origin === "a11y" || origin === "swiftui";
}

function touchPixels(rect: Rect, scale: number): Rect {
  const x = Math.ceil(rect.x * scale);
  const y = Math.ceil(rect.y * scale);
  return {
    x,
    y,
    width: Math.ceil((rect.x + rect.width) * scale) - x,
    height: Math.ceil((rect.y + rect.height) * scale) - y,
  };
}

function roundedPixels(rect: Rect, scale: number): Rect {
  return {
    x: Math.round(rect.x * scale),
    y: Math.round(rect.y * scale),
    width: Math.round(rect.width * scale),
    height: Math.round(rect.height * scale),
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

function scaleActionParams(params: ActionParams, scale: number): ActionParams {
  const drag =
    params.drag?.minimumDistance !== undefined
      ? { ...params.drag, minimumDistance: params.drag.minimumDistance * scale }
      : params.drag;
  const longPressDrag =
    params.longPressDrag?.minimumDistance !== undefined
      ? { ...params.longPressDrag, minimumDistance: params.longPressDrag.minimumDistance * scale }
      : params.longPressDrag;
  if (drag === params.drag && longPressDrag === params.longPressDrag) return params;
  return {
    ...params,
    ...(drag ? { drag } : {}),
    ...(longPressDrag ? { longPressDrag } : {}),
  };
}

function scaleNode(node: RawNode, scale: number): RawNode {
  const { children: _ignored, ...rest } = node;
  const scaleRect = isNativeIosNode(node) ? touchPixels : roundedPixels;
  const out: RawNode = { ...rest, bounds: scaleRect(node.bounds, scale) };
  if (!out.ext) return out;
  const { occlusion, hitPath, actionParams, touch } = out.ext;
  const gesture = gestureBinding(out);
  const validActionParams =
    actionParams && checkSchema<ActionParams>(ActionParamsSchema, actionParams)
      ? actionParams
      : undefined;
  if (!touch?.clip && !occlusion && !hitPath && !gesture && !validActionParams) return out;
  out.ext = { ...out.ext };
  if (touch?.clip) out.ext.touch = { ...touch, clip: scaleRect(touch.clip, scale) };
  if (occlusion) {
    out.ext.occlusion = {
      ...occlusion,
      tested: scaleRect(occlusion.tested, scale),
      blockers: occlusion.blockers.map((blocker) =>
        blocker.cells
          ? { ...blocker, cells: blocker.cells.map((rect) => scaleRect(rect, scale)) }
          : blocker,
      ),
      remaining: occlusion.remaining.map((rect) => scaleRect(rect, scale)),
    };
  }
  if (hitPath) {
    out.ext.hitPath = {
      ...hitPath,
      clip: scaleRect(hitPath.clip, scale),
      elements: hitPath.elements.map(({ verb, coords }) => ({
        verb,
        coords: coords.map((n) => n * scale),
      })),
    };
  }
  if (gesture) out.ext.gesture = { ...gesture, tree: scaleGesture(gesture.tree, scale) };
  if (validActionParams) out.ext.actionParams = scaleActionParams(validActionParams, scale);
  return out;
}

function scaleScreen(screen: ScreenInfo): ScreenInfo {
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

export function normalizeTreeToPixels(raw: UiGetTreeResult): UiGetTreeResult {
  if (raw.screen.unit === "px") return raw;
  const scale = raw.screen.scale;
  return {
    ...raw,
    screen: scaleScreen(raw.screen),
    roots: mapTree(raw.roots, (node) => scaleNode(node, scale)),
  };
}
