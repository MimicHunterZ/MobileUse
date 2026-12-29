import assert from "node:assert/strict";
import type { NodeState } from "@mimichunterz/mobileuse-protocol";

export type Json = ReturnType<typeof JSON.parse>;
export type Rect = { x: number; y: number; width: number; height: number };
export interface Item {
  id: number;
  rootId: number;
  simpleName: string;
  testId: string;
  text: string;
  label: string;
  value: string;
  hint: string;
  actions: string[];
  state: NodeState;
  bounds: Rect;
  origin: string;
  source: string;
  role: string;
  ios: Json;
  touch: Json;
  window: Json;
  occlusion: Json;
  hitPath: Json;
  gesture: Json;
  actionParams: Json;
  visibility: Json;
  children?: Item[];
  isContainer?: boolean;
  isPresented?: boolean;
}

export function walk(items: Item[]): Item[] {
  return items.flatMap((node) => [node, ...walk(node.children ?? [])]);
}
export function one<T>(items: T[]): T {
  assert.equal(items.length, 1, JSON.stringify(items));
  return items[0] as T;
}
export function tagged(nodes: Item[]) {
  return (name: string) => one(nodes.filter((n) => n.testId === name));
}
export function ref(n: Item) {
  return `@${n.id}`;
}
