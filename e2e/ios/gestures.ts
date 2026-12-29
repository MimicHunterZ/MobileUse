import assert from "node:assert/strict";
import { type Item, type Json, one, tagged, walk } from "./nodes.ts";

export function checkGestureBindings(nodes: Item[], scale: number) {
  assert.equal(nodes.filter((node) => node.gesture).length, 9);
  const tag = tagged(nodes);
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
  for (const [key, priority] of [
    ["priority", "high"],
    ["simultaneous", "simultaneous"],
  ] as const) {
    const pair = bindings(key);
    assert.deepEqual(
      pair.map((n) => n.gesture),
      [
        { priority, mask: 3, tree: tap },
        { priority: "default", mask: 3, tree: tap },
      ],
    );
    for (const binding of pair) assert.deepEqual(binding.actions, ["click"]);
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
}
