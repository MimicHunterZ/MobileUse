import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { type PixelTree, sameRect } from "./tree-units.ts";

function canMark(node: RawNode): boolean {
  return node.visibility?.kind !== "hidden" && node.visibility?.kind !== "offscreen";
}

export function clipToken(
  node: RawNode,
  screen: PixelTree["screen"],
  parent?: RawNode,
): string | undefined {
  const { bounds } = node;
  if (!canMark(node) || (parent && canMark(parent) && sameRect(bounds, parent.bounds))) return;
  const { x, y, width, height } = bounds;
  const right = x + width;
  const bottom = y + height;
  if (x >= 0 && y >= 0 && right <= screen.width && bottom <= screen.height) return;

  const insideWidth = Math.min(right, screen.width) - Math.max(x, 0);
  const insideHeight = Math.min(bottom, screen.height) - Math.max(y, 0);
  if (insideWidth <= 0 || insideHeight <= 0) return;

  const edges = [];
  if (y < 0) edges.push("top");
  if (right > screen.width) edges.push("right");
  if (bottom > screen.height) edges.push("bottom");
  if (x < 0) edges.push("left");
  const percent = Math.round((insideWidth * insideHeight * 100) / (width * height));
  return `clipped=${edges.join("+")}:${Math.max(1, Math.min(99, percent))}%`;
}
