import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

export function verifyPixels(name, raw, screenshot) {
  const { width, height } = raw.screen;
  const data = execFileSync("magick", ["png:-", "-depth", "8", "rgb:-"], {
    input: screenshot,
    maxBuffer: width * height * 4,
  });
  assert.equal(data.length, width * height * 3);
  const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
  const all = flatten(raw.tree);
  assert.equal(
    all.filter((n) => n.text?.startsWith("Android TextView #0")).length,
    name === "dual" ? 2 : 1,
  );
  const views = all.filter((n) => n.simpleName === "FlutterView");
  assert.equal(views.length, name === "dual" ? 2 : 1);
  const result = [];
  for (const [index, host] of views.entries()) {
    const nodes = flatten([host]);
    const mount = nodes.find((n) => n.ext?.platformViewId === 0);
    const native = mount.children.find((n) => n.origin === "view");
    const tag = index === 0 ? "dual-A" : "dual-B";
    const suffix = name === "dual" ? ` ${tag}` : "";
    assert.equal(native.text, `Android TextView #0${suffix}`);
    if (name === "dual") assert(nodes.some((n) => n.text === `Snapshot / ${tag}`));
    function check(n, color) {
      let left = width,
        top = height,
        right = -1,
        bottom = -1;
      for (let y = host.bounds.y; y < host.bounds.y + host.bounds.height; y++) {
        for (let x = 0; x < width; x++) {
          const i = 3 * (y * width + x);
          if (data[i] !== color[0] || data[i + 1] !== color[1] || data[i + 2] !== color[2])
            continue;
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
      const pixels = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
      result.push({ ref: n.id, bounds: n.bounds, pixels });
      for (const key of Object.keys(pixels))
        assert(Math.abs(pixels[key] - n.bounds[key]) <= 2, JSON.stringify(result));
    }
    check(native, [252, 231, 188]);
    if (name === "dual")
      check(
        nodes.find((n) => n.testId === "marker"),
        index === 0 ? [232, 19, 88] : [0, 115, 203],
      );
  }
  return result;
}
