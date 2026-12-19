import assert from "node:assert/strict";
import { test } from "vitest";
import { type Json, one, type Rect, ref, refreshed, run, walk } from "./fixture.ts";
import { device, output, sim } from "./host.ts";

function edges({ x, y, width, height }: Rect) {
  return [x, y, x + width, y + height] as const;
}
function colorEdges(path: string, color: string) {
  const geometry = output(
    "magick",
    path,
    "-alpha",
    "off",
    "-fuzz",
    "4%",
    "-fill",
    "black",
    "+opaque",
    color,
    "-format",
    "%@",
    "info:",
  );
  assert.match(geometry, /^\d+x\d+\+\d+\+\d+$/);
  const [width, height, x, y] = geometry.split(/[x+]/).map(Number) as [
    number,
    number,
    number,
    number,
  ];
  assert(width > 0 && height > 0);
  return edges({ x, y, width, height });
}
function compare(actual: readonly number[], expected: readonly number[]) {
  assert(
    actual.every((v, i) => Math.abs(v - Number(expected[i])) <= 1),
    JSON.stringify({ actual, expected }),
  );
}
test("SwiftUI layout, clipping and transformations", () =>
  run("Demo", ["-scenario", "layout"], async ({ advance, capture, query, expand }) => {
    for (const step of ["initial", "scrolled", "transformed"]) {
      const scrolled = step !== "initial";
      if (scrolled) await advance(1000);
      const { view, nodes, tag, image, scale } = capture(false, "layout", step);
      sim("io", device, "screenshot", image);
      assert.deepEqual(
        new Set(nodes.filter((n) => n.origin === "swiftui").map((n) => n.ext.geometry)),
        new Set(["layout", "drawing", "mount", "children", "shared"]),
      );
      for (const n of nodes) {
        const children = n.children ?? [];
        if (n.ext?.geometry === "mount")
          assert.deepEqual(n.bounds, one(children.filter((c) => c.origin === "uikit")).bounds);
        if (n.ext?.geometry === "children") {
          const independent = children
            .filter((c) => c.ext.geometry !== "shared")
            .map((c) => edges(c.bounds));
          compare(edges(n.bounds), [
            Math.min(...independent.map((e) => e[0])),
            Math.min(...independent.map((e) => e[1])),
            Math.max(...independent.map((e) => e[2])),
            Math.max(...independent.map((e) => e[3])),
          ]);
        }
        if (children.some((c) => c.ext?.geometry === "shared"))
          one(children.filter((c) => c.origin === "swiftui"));
      }
      const displayed = new Set(walk(view.tree).map((n) => n.id));
      function text(value: string) {
        const match = one(nodes.filter((n) => n.text === value));
        assert.equal(displayed.has(match.id), !match.visibility);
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
      assert.equal(label.ext.geometry, "drawing");
      assert(
        walk([submit]).includes(label) &&
          submit.actions.includes("click") &&
          displayed.has(submit.id),
      );
      assert(submit.bounds.width > label.bounds.width);
      const duplicates = nodes
        .filter((n) => n.text === "Duplicate")
        .map((n) => edges(n.bounds))
        .sort((a, b) => a[0] - b[0]);
      assert(duplicates.length === 2 && Number(duplicates[0]?.[2]) < Number(duplicates[1]?.[0]));
      const rows = nodes.filter((n) => n.text?.startsWith("Row "));
      assert(rows.length < 50 && rows.every((n) => n.ext.geometry === "layout"));
      const visible = rows.filter((n) => !n.visibility).sort((a, b) => a.bounds.y - b.bounds.y);
      assert.deepEqual(
        visible.map((n) => n.text),
        Array.from({ length: 5 }, (_, i) => `Row ${i + (scrolled ? 10 : 0)}`),
      );
      assert(rows.every((n) => displayed.has(n.id) === visible.includes(n)));
      assert(
        nodes.some(
          (n) => n.ext?.geometry === "children" && n.children?.some((c) => visible.includes(c)),
        ),
      );
      const native = text("Native");
      compare(edges(native.bounds), colorEdges(image, "blue"));
      const [l, t, r, b] = edges(label.bounds),
        [x1, y1, x2, y2] = colorEdges(image, "red");
      assert(l <= x1 && x2 <= r && t <= y1 && y2 <= b);
      if (step === "transformed")
        assert(native.bounds.width < 160 * scale && native.bounds.height > 36 * scale);
      else {
        const viewport = tag("viewport").bounds,
          lazy = tag("lazy").bounds;
        assert(
          Math.abs(text("Partial").bounds.y - viewport.y - (64 - 198 * Number(scrolled)) * scale) <=
            1,
        );
        assert(
          nodes.some(
            (n) =>
              n.bounds.height === 50 * 48 * scale &&
              Math.abs(n.bounds.y - lazy.y + 480 * scale * Number(scrolled)) <= 1,
          ),
        );
        const [left, top, right, bottom] = edges(text(scrolled ? "Tail" : "Partial").bounds);
        const end = edges(viewport)[3];
        assert(top < end && end < bottom);
        compare([left, top, right, end], colorEdges(image, scrolled ? "magenta" : "lime"));
      }
      const result = query("find", "Clipped", "--exact");
      refreshed(view, result);
      assert.equal(one<Json>(result.matches).ref, ref(text("Clipped")));
      expand(view, text("Clipped"));
    }
  }));
