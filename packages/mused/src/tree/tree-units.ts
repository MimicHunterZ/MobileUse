import type {
  ActionParams,
  GestureTree,
  RawNode,
  Rect,
  ScreenInfo,
  UiGetTreeResult,
} from "@mimichunterz/mobileuse-protocol";
import { mapTree } from "./tree-walk.ts";

export type PixelTree = UiGetTreeResult & { screen: { unit: "px" } };

function scaleRect(rect: Rect, scale: number): Rect {
  const x = Math.ceil(rect.x * scale);
  const y = Math.ceil(rect.y * scale);
  return {
    x,
    y,
    width: Math.ceil((rect.x + rect.width) * scale) - x,
    height: Math.ceil((rect.y + rect.height) * scale) - y,
  };
}

function scaleGesture(tree: GestureTree, scale: number): GestureTree {
  const root = { ...tree };
  const pending: GestureTree[] = [root];
  for (let node = pending.pop(); node; node = pending.pop()) {
    switch (node.kind) {
      case "drag":
        node.minimumDistance *= scale;
        break;
      case "longPress":
        node.maximumDistance *= scale;
        break;
      case "exclusive":
      case "sequence":
      case "simultaneous":
        node.children = [{ ...node.children[0] }, { ...node.children[1] }];
        pending.push(...node.children);
        break;
    }
  }
  return root;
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
  const out: RawNode = { ...rest, bounds: scaleRect(node.bounds, scale) };
  if (!out.ext) return out;
  const { occlusion, hitPath, actionParams, touch, gesture } = out.ext;
  if (!touch?.clip && !occlusion && !hitPath && !gesture && !actionParams) return out;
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
      elements: hitPath.elements.map((element) => ({
        ...element,
        coords: element.coords.map((n) => n * scale),
      })),
    };
  }
  if (gesture) out.ext.gesture = { ...gesture, tree: scaleGesture(gesture.tree, scale) };
  if (actionParams) out.ext.actionParams = scaleActionParams(actionParams, scale);
  return out;
}

function scaleScreen(screen: ScreenInfo): PixelTree["screen"] {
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

export function normalizeTreeToPixels(raw: UiGetTreeResult): PixelTree {
  if (raw.screen.unit === "px") return raw as PixelTree;
  const scale = raw.screen.scale;
  return {
    ...raw,
    screen: scaleScreen(raw.screen),
    roots: mapTree(raw.roots, (node) => scaleNode(node, scale)),
  };
}
