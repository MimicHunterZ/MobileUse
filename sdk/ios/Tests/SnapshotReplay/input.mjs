import assert from "node:assert/strict";
import { one, tagged, walk } from "../../../../e2e/ios/nodes.ts";
import { prepareGesture } from "../../../../packages/mobileuse-daemon/src/input/input-gesture.ts";
import { targetGeometry } from "../../../../packages/mobileuse-daemon/src/input/live-resolver.ts";
import { SnapshotIndex } from "../../../../packages/mobileuse-daemon/src/snapshot/snapshot-nodes.ts";

// Only plan coordinates. No event is sent and no successful receipt is simulated.
export function checkCoordinates({ raw }, step) {
  const index = new SnapshotIndex(raw);
  const nodes = walk(raw.roots);
  const tag = tagged(nodes);
  const text = (value) => one(nodes.filter((n) => n.text === value));
  const geometry = (node) => targetGeometry(index.resolve(node.id));
  function plan(node, params, end) {
    return prepareGesture(
      { ...params, target: { ref: node.id } },
      raw.screen,
      { start: geometry(node), end: end && geometry(end) },
      (point) => point,
    );
  }
  function inside(point, rect) {
    assert(point.x >= rect.x && point.x < rect.x + rect.width);
    assert(point.y >= rect.y && point.y < rect.y + rect.height);
  }

  const lazy = tag("lazy");
  const swipe = plan(lazy, { action: "swipe", direction: "up", distance: 0.5, durationMs: 200 });
  assert.equal(swipe.point.x, swipe.end.x);
  assert(swipe.point.y > swipe.end.y);
  inside(swipe.point, lazy.bounds);
  inside(swipe.end, lazy.bounds);
  const visible = text(step === "initial" ? "Partial" : "Tail");
  const tap = plan(visible, { action: "tap" });
  inside(tap.point, visible.bounds);
  inside(tap.point, tag("viewport").bounds);
  assert.throws(() => plan(text("Clipped"), { action: "tap" }), { code: "OFFSCREEN" });

  const native = text("Native");
  const submit = tag("submit");
  const drag = plan(
    native,
    { action: "drag", end: { ref: submit.id }, holdMs: 100, durationMs: 300, pauseMs: 0 },
    submit,
  );
  inside(drag.point, native.bounds);
  inside(drag.end, submit.bounds);
  if (step === "transformed") {
    // LayoutSample rotates by 5 degrees and scales the native view by 0.75
    // along x. Invert the declared transform independently of the SDK path.
    const { x, y, width, height } = native.bounds;
    const dx = drag.point.x - (x + width / 2);
    const dy = drag.point.y - (y + height / 2);
    const theta = Math.PI / 36;
    assert(Math.abs(dx * Math.cos(theta) + dy * Math.sin(theta)) < 60 * raw.screen.scale);
    assert(Math.abs(dy * Math.cos(theta) - dx * Math.sin(theta)) < 18 * raw.screen.scale);
    assert(geometry(native).shape.paths.length > 0);
  } else {
    assert.equal(swipe.point.y - swipe.end.y, 120 * raw.screen.scale);
    assert.equal(geometry(native).shape.paths.length, 0);
  }

  const gesture = plan(submit, {
    action: "gesture",
    tracks: [
      [
        [0, 0.25, 0.5],
        [150, 0.75, 0.5],
      ],
      [
        [50, 0.75, 0.5],
        [150, 0.25, 0.5],
      ],
    ],
  });
  const { x, y, width, height } = submit.bounds;
  const left = x + width / 4,
    right = x + (3 * width) / 4,
    middle = y + height / 2;
  assert.equal(gesture.peak, 2);
  assert.equal(gesture.plannedDurationMs, 150);
  assert.deepEqual(gesture.frames, [
    { time: 0, up: [], segments: [[0, left, middle, 150, right, middle]] },
    { time: 50, up: [], segments: [[1, right, middle, 150, left, middle]] },
    { time: 150, up: [0, 1], segments: [] },
  ]);
}
