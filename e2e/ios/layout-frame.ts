import assert from "node:assert/strict";
import { type Item, one, type Rect } from "./nodes.ts";

export function edges({ x, y, width, height }: Rect) {
  return [x, y, x + width, y + height] as const;
}
export function compare(actual: readonly number[], expected: readonly number[]) {
  assert(
    actual.every((v, i) => Math.abs(v - Number(expected[i])) <= 1),
    JSON.stringify({ actual, expected }),
  );
}
export function layoutText(nodes: Item[], value: string) {
  return one(nodes.filter((node) => node.text === value));
}
