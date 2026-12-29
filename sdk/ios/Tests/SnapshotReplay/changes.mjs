import assert from "node:assert/strict";
import { one, ref, tagged, walk } from "../../../../e2e/ios/nodes.ts";
import { describeChanges } from "../../../../packages/mobileuse-daemon/src/snapshot/changes.ts";

// Compare only snapshots produced by this run. The three global tree commands
// do not inject input or manufacture a post-input receipt.
export function checkChanges([initial, scrolled, transformed]) {
  function compare(before, after) {
    const json = describeChanges(before, after, "json");
    const text = describeChanges(before, after, "text");
    for (const diff of [json, text]) {
      assert.equal(diff.kind, "diff");
      assert.equal(diff.snapshotId, after.snapshotId);
      assert.equal(diff.baseSnapshotId, before.snapshotId);
    }
    assert.equal(json.screen, undefined);
    return { json, lines: text.text.split("\n").map((s) => s.trim()) };
  }

  const nodes = walk(initial.raw.roots);
  const text = (value) => ref(one(nodes.filter((n) => n.text === value)));
  const scroll = compare(initial, scrolled);
  for (const name of ["Top", "Partial", "Clipped"]) {
    assert.deepEqual(scroll.json.changed[text(name)].visibility, {
      kind: "offscreen",
      direction: "above",
    });
  }
  for (const name of ["Bottom", "Tail"])
    assert.equal(scroll.json.changed[text(name)].visibility, null);
  for (let i = 0; i < 5; i++) {
    assert(scroll.lines.includes(`- ${text(`Row ${i}`)}`));
    assert(scroll.lines.some((line) => line.startsWith("+ ") && line.endsWith(`"Row ${10 + i}"`)));
  }
  const change = compare(scrolled, transformed);
  const native = change.json.changed[text("Native")];
  assert(native.bounds.width < 160 * initial.raw.screen.scale);
  assert(native.bounds.height > 36 * initial.raw.screen.scale);
  assert.deepEqual(
    native.hitPath.elements.map((e) => e.verb),
    ["M", "L", "L", "L", "Z"],
  );
  const button = tagged(nodes)("save");
  assert.equal(button.visibility.kind, "blocked");
  assert.equal(change.json.changed[ref(button)].visibility, null);
  assert(
    change.lines.some((line) => line.includes(`UIButton ${ref(button)} id=save blocked=false`)),
  );
}
