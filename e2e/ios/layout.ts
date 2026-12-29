import assert from "node:assert/strict";
import { type Item, one, type Rect, tagged, walk } from "./nodes.ts";

export function edges({ x, y, width, height }: Rect) {
  return [x, y, x + width, y + height] as const;
}
export function compare(actual: readonly number[], expected: readonly number[]) {
  assert(
    actual.every((v, i) => Math.abs(v - Number(expected[i])) <= 1),
    JSON.stringify({ actual, expected }),
  );
}
export function layout(step: string, nodes: Item[], scale: number, tree?: Item[]) {
  const scrolled = step !== "initial";
  const tag = tagged(nodes);
  assert.deepEqual(
    new Set(nodes.filter((n) => n.origin === "swiftui").map((n) => n.ios.geometry)),
    new Set(["layout", "drawing", "mount", "children", "shared"]),
  );
  for (const n of nodes) {
    const children = n.children ?? [];
    if (n.ios?.geometry === "mount")
      assert.deepEqual(n.bounds, one(children.filter((c) => c.origin === "uikit")).bounds);
    if (n.ios?.geometry === "children") {
      const independent = children
        .filter((c) => c.ios.geometry !== "shared")
        .map((c) => edges(c.bounds));
      compare(edges(n.bounds), [
        Math.min(...independent.map((e) => e[0])),
        Math.min(...independent.map((e) => e[1])),
        Math.max(...independent.map((e) => e[2])),
        Math.max(...independent.map((e) => e[3])),
      ]);
    }
    if (children.some((c) => c.ios?.geometry === "shared"))
      one(children.filter((c) => c.origin === "swiftui"));
  }
  const displayed = tree && new Set(walk(tree).map((n) => n.id));
  function text(value: string) {
    const match = one(nodes.filter((n) => n.text === value));
    if (displayed) assert.equal(displayed.has(match.id), !match.visibility);
    return match;
  }
  for (const [value, direction] of Object.entries({
    Top: scrolled ? "above" : null,
    Partial: scrolled ? "above" : null,
    Clipped: scrolled ? "above" : "below",
    Bottom: scrolled ? null : "below",
    Tail: scrolled ? null : "below",
  })) {
    assert.deepEqual(
      text(value).visibility,
      direction ? { kind: "offscreen", direction } : undefined,
    );
  }
  const label = text("Submit"),
    submit = tag("submit");
  assert.equal(label.ios.geometry, "drawing");
  assert(
    walk([submit]).includes(label) &&
      submit.actions.includes("click") &&
      (!displayed || displayed.has(submit.id)),
  );
  assert(submit.bounds.width > label.bounds.width);
  const duplicates = nodes
    .filter((n) => n.text === "Duplicate")
    .map((n) => edges(n.bounds))
    .sort((a, b) => a[0] - b[0]);
  assert(duplicates.length === 2 && Number(duplicates[0]?.[2]) < Number(duplicates[1]?.[0]));
  const rows = nodes.filter((n) => n.text?.startsWith("Row "));
  assert(rows.length < 50 && rows.every((n) => n.ios.geometry === "layout"));
  const visible = rows.filter((n) => !n.visibility).sort((a, b) => a.bounds.y - b.bounds.y);
  assert.deepEqual(
    visible.map((n) => n.text),
    Array.from({ length: 5 }, (_, i) => `Row ${i + (scrolled ? 10 : 0)}`),
  );
  if (displayed) assert(rows.every((n) => displayed.has(n.id) === visible.includes(n)));
  assert(
    nodes.some(
      (n) => n.ios?.geometry === "children" && n.children?.some((c) => visible.includes(c)),
    ),
  );
  const native = text("Native");
  if (step === "transformed")
    assert(native.bounds.width < 160 * scale && native.bounds.height > 36 * scale);
  else {
    const viewport = tag("viewport").bounds,
      lazy = tag("lazy").bounds;
    assert(
      Math.abs(text("Partial").bounds.y - viewport.y - (64 - 198 * Number(scrolled)) * scale) <= 1,
    );
    assert(
      nodes.some(
        (n) =>
          n.bounds.height === 50 * 48 * scale &&
          Math.abs(n.bounds.y - lazy.y + 480 * scale * Number(scrolled)) <= 1,
      ),
    );
    const [, top, , bottom] = edges(text(scrolled ? "Tail" : "Partial").bounds);
    const end = edges(viewport)[3];
    assert(top < end && end < bottom);
  }
  return { native, label, text };
}
