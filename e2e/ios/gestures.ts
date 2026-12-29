import assert from "node:assert/strict";
import { type Item, type Json, one, tagged, walk } from "./nodes.ts";

type Operation = "tap" | "double" | "hold" | "drag" | "holdDrag" | "vertical" | "control";
export type Point = { x: number; y: number; operation: Operation; expected: string; ref: number };

export function gestures(nodes: Item[], scale: number) {
  const tag = tagged(nodes);
  const points: Point[] = [];
  function add(key: string, operation: Operation, expected: string) {
    const node = tag(key);
    const { x, y, width, height } = node.bounds;
    points.push({
      x: (x + width / 2) / scale,
      y: (y + height / 2) / scale,
      operation,
      expected,
      ref: node.id,
    });
  }
  function bindings(key: string) {
    return walk([tag(key)]).filter((n) => n.gesture);
  }
  function check(key: string, actions: string[], params: Json, tree: Json) {
    const node = one(bindings(key));
    assert.deepEqual(node.actions, actions);
    assert.deepEqual(node.actionParams, params);
    assert.deepEqual(node.gesture, { priority: "default", mask: 3, tree });
  }
  const tap = { kind: "tap", count: 1 };
  for (const [key, priority, expected] of [
    ["priority", "high", "父优先"],
    ["simultaneous", "simultaneous", "子点击+父同时"],
  ] as const) {
    assert.deepEqual(
      bindings(key).map((n) => n.gesture),
      [
        { priority, mask: 3, tree: tap },
        { priority: "default", mask: 3, tree: tap },
      ],
    );
    add(key, "tap", expected);
  }
  const exclusive = (gesture: Json) => ({ kind: "exclusive", children: [gesture, tap] });
  check("exclusive", ["doubleClick", "click"], undefined, exclusive({ kind: "tap", count: 2 }));
  check(
    "press",
    ["longClick", "click"],
    { longClick: { minimumDurationMs: 400 } },
    exclusive({ kind: "longPress", seconds: 0.4, maximumDistance: 10 * scale }),
  );
  check(
    "drag",
    ["drag", "click"],
    { drag: { minimumDistance: 15 * scale } },
    exclusive({ kind: "drag", minimumDistance: 15 * scale }),
  );
  const drag = { kind: "drag", minimumDistance: 12 * scale };
  check(
    "sequence",
    ["longPressDrag"],
    { longPressDrag: { minimumDurationMs: 350, minimumDistance: 12 * scale } },
    {
      kind: "sequence",
      children: [{ kind: "longPress", seconds: 0.35, maximumDistance: 10 * scale }, drag],
    },
  );
  const scroll = one(bindings("scroll-drag"));
  assert.deepEqual(scroll.actions, ["drag"]);
  assert.deepEqual(scroll.actionParams, { drag: { minimumDistance: 12 * scale } });
  assert.deepEqual(scroll.gesture, { priority: "simultaneous", mask: 3, tree: drag });
  add("exclusive", "tap", "单击");
  add("exclusive", "double", "双击");
  add("press", "tap", "轻点");
  add("press", "hold", "长按");
  add("drag", "tap", "点击");
  add("drag", "drag", "拖动");
  add("sequence", "drag", "无回调");
  add("sequence", "holdDrag", "长按拖动");
  add("scroll-drag", "drag", "横拖");
  add("scroll-drag", "vertical", "纵拖+滚动");
  const viewport = one(nodes.filter((n) => n.actions.includes("scroll")));
  const { x, y, width, height } = viewport.bounds;
  points.push({
    x: (x + width / 2) / scale,
    y: (y + height) / scale - 4,
    operation: "control",
    expected: "滚动",
    ref: viewport.id,
  });
  return points;
}
