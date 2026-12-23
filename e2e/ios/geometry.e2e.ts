import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import type { OffscreenDirection } from "@mimichunterz/mobileuse-protocol";
import { test } from "vitest";
import { type Json, one, type Rect, ref, refreshed, run, walk } from "./fixture.ts";
import { device, output, sim } from "./host.ts";

function screenshot(path: string, screen: Json) {
  sim("io", device, "screenshot", path);
  const png = readFileSync(path);
  let width = png.readUInt32BE(16),
    height = png.readUInt32BE(20);
  if (width < height && screen.rotation === 90) {
    output("magick", path, "-rotate", "-90", path);
    [width, height] = [height, width];
  }
  assert.deepEqual([width, height], [screen.width, screen.height]);
  const rgb = execFileSync("magick", [path, "-depth", "8", "rgb:-"], { maxBuffer: Infinity });
  return ({ x, y, width: w, height: h }: Rect, color: string) => {
    for (const px of [x - 1, x, x + w - 1, x + w])
      for (const py of [y - 1, y, y + h - 1, y + h]) {
        const offset = (py * width + px) * 3;
        const bits = [...rgb.subarray(offset, offset + 3)].map((c) => Number(c > 150)).join("");
        assert.equal(
          bits === color,
          px >= x && px < x + w && py >= y && py < y + h,
          JSON.stringify({ px, py, bits, color, path }),
        );
      }
  };
}
test("screen coordinates, clipping and cell reuse", () =>
  run("Geometry", [], async ({ advance, capture, query, expand }) => {
    for (const step of ["initial", "scrolled", "landscape"]) {
      const rotated = step === "landscape",
        scrolled = step !== "initial";
      if (scrolled) await advance(1000);
      const { full, nodes, tag, scale, view, image } = capture(false, "geometry", step);
      const displayed = (name: string) => walk(view.tree).filter((n) => n.testId === name);
      const counts = view.counters[ref(tag("viewport"))],
        screen = full.screen;
      assert.equal(screen.rotation, rotated ? 90 : 0);
      assert.equal(screen.width > screen.height, rotated);
      const ox = (rotated ? 72 : 32) * scale,
        oy = rotated ? screen.height - 304 * scale : 72 * scale;
      assert.deepEqual(screen.windowOrigin, { x: ox, y: oy });
      const pixels = screenshot(image, screen);
      function bounds(x: number, y: number, width: number, height: number) {
        return {
          x: ox + x * scale,
          y: oy + y * scale,
          width: width * scale,
          height: height * scale,
        };
      }
      const offset = scrolled ? 60 : 0;
      assert.deepEqual(
        tag("offset").bounds,
        rotated ? bounds(0, 0, 248, 272) : bounds(0, 0, 272, 248),
      );
      assert.deepEqual(tag("viewport").bounds, bounds(32, 8, 200, 80));
      assert.deepEqual(tag("transformed").bounds, bounds(157, 94, 16, 60));
      assert.deepEqual(tag("partial").bounds, bounds(42, 108, 90, 40));
      assert.deepEqual(tag("marker").bounds, bounds(40, 60 - offset, 44, 24));
      assert.deepEqual(tag("visible").bounds, bounds(112, 72 - offset, 64, 16));
      pixels(tag("transformed").bounds, "001");
      pixels(bounds(52, 114, 60, 20), "011");
      pixels(scrolled ? bounds(40, 8, 44, 16) : tag("marker").bounds, "100");
      pixels(tag("visible").bounds, "110");
      for (const name of ["transformed", "partial", "marker", "visible"]) {
        assert(!tag(name).visibility);
        assert.deepEqual(one(displayed(name)), tag(name));
      }
      assert(!displayed("folded").length && counts.folded >= 1);
      for (const name of ["hidden", "hiddenChild", "transparent"]) {
        assert.deepEqual(tag(name).visibility, { kind: "hidden" });
        assert(!displayed(name).length);
      }
      const directions: Record<string, OffscreenDirection> = {
        ...(!scrolled && { below: "below" }),
        above: "above",
        left: "left",
        right: "right",
        outside: "right",
        outerClip: "right",
        innerClip: "above",
      };
      if (scrolled) assert(displayed("below").length && !tag("below").visibility);
      for (const [name, direction] of Object.entries(directions)) {
        assert.deepEqual(tag(name).visibility, { kind: "offscreen", direction });
        assert(!displayed(name).length);
      }
      for (const [key, count] of Object.entries({
        above: 1,
        left: 1,
        right: 2,
        below: Number(!scrolled),
      }))
        assert.equal(counts[key] ?? 0, count);
      assert(counts.hidden >= 2);
      const value = tag("table").value,
        split = value.indexOf(" ");
      const expected = scrolled ? [0, 1, 10, 11, 20, 21] : [0, 1];
      assert.deepEqual(
        JSON.parse(value.slice(split + 1)).sort((a: number, b: number) => a - b),
        expected,
      );
      assert.equal(Number(value.slice(0, split)) > 0, scrolled);
      // A cell and its accessibility element can share the same identifier.
      for (const i of expected.slice(-2)) {
        one(nodes.filter((n) => n.origin === "uikit" && n.testId === `item-${i}`));
      }
      for (const n of nodes)
        if (n.testId?.startsWith("item-")) assert(expected.includes(Number(n.testId.slice(5))));
      if (!scrolled)
        for (const [name, visibility] of [
          ["hiddenChild", "hidden"],
          ["outside", "offscreen(right)"],
          ["folded", undefined],
        ] as const) {
          const item = tag(name),
            result = query("find", "--id", name);
          refreshed(view, result);
          const match = one<Json>(result.matches);
          assert.equal(match.ref, ref(item));
          assert.equal(match.visibility, visibility);
          const compact = query("tree", match.ref, "--format", "json");
          refreshed(view, compact);
          assert.equal(compact.tree[0].id, item.id);
          expand(view, item);
        }
    }
  }));
