import assert from "node:assert/strict";
import { test } from "vitest";
import { type Json, one, ref, refreshed, run } from "./fixture.ts";
import { device, output, sim } from "./host.ts";
import { checkLayout } from "./layout.ts";
import { compare, edges, layoutText } from "./layout-frame.ts";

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
test("SwiftUI layout, clipping and transformations", () =>
  run("Demo", ["-scenario", "layout"], async ({ advance, capture, query, expand }) => {
    for (const step of ["initial", "scrolled", "transformed"]) {
      const scrolled = step !== "initial";
      if (scrolled) await advance(1000);
      const { view, nodes, tag, image, scale } = capture(false, "layout", step);
      sim("io", device, "screenshot", image);
      checkLayout(step, nodes, scale, view.tree);
      const text = (value: string) => layoutText(nodes, value);
      const native = text("Native"),
        label = text("Submit");
      compare(edges(native.bounds), colorEdges(image, "blue"));
      const [l, t, r, b] = edges(label.bounds),
        [x1, y1, x2, y2] = colorEdges(image, "red");
      assert(l <= x1 && x2 <= r && t <= y1 && y2 <= b);
      if (step !== "transformed") {
        const [left, top, right] = edges(text(scrolled ? "Tail" : "Partial").bounds);
        const end = edges(tag("viewport").bounds)[3];
        compare([left, top, right, end], colorEdges(image, scrolled ? "magenta" : "lime"));
      }
      const result = query("find", "Clipped", "--exact");
      refreshed(view, result);
      assert.equal(one<Json>(result.matches).ref, ref(text("Clipped")));
      expand(view, text("Clipped"));
    }
  }));
