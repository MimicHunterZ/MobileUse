import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function verifyPixels(name, raw, screenshot, platform = "android") {
  const ios = platform === "ios";
  const label = ios ? "iOS UILabel #0" : "Android TextView #0";
  const origin = ios ? "uikit" : "view";
  const tolerance = ios ? 2 : 0;
  const engines = name === "hybrid" ? [""] : ["dual-A", name === "rebuilt" ? "dual-C" : "dual-B"];
  const { width, height } = raw.screen;
  const data = execFileSync("magick", ["png:-", "-depth", "8", "rgb:-"], {
    input: screenshot,
    maxBuffer: width * height * 4,
  });
  assert.equal(data.length, width * height * 3);
  const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
  const all = flatten(raw.tree);
  assert.equal(all.filter((n) => n.text?.startsWith(label)).length, engines.length);
  const views = all.filter((n) => n.simpleName === "FlutterView");
  assert.equal(views.length, engines.length);
  const result = [];
  for (const [index, host] of views.entries()) {
    const nodes = flatten([host]);
    const mounts = nodes.filter((n) => n.ext?.platformViewId === 0);
    assert.equal(mounts.length, 1, `${name}: expected one PlatformView #0 per engine`);
    const [mount] = mounts;
    const native = (mount.children ?? []).find((n) => n.origin === origin);
    assert(native, `${name}: expected native child under PlatformView #0`);
    const tag = engines[index];
    const suffix = tag ? ` ${tag}` : "";
    assert.equal(native.text, `${label}${suffix}`);
    if (tag) assert(nodes.some((n) => n.text === `Snapshot / ${tag}`));
    function check(n, color) {
      let left = width;
      let top = height;
      let right = -1;
      let bottom = -1;
      const yStart = Math.max(0, host.bounds.y);
      const yEnd = Math.min(height, host.bounds.y + host.bounds.height);
      for (let y = yStart; y < yEnd; y++) {
        for (let x = 0; x < width; x++) {
          const i = 3 * (y * width + x);
          if (
            Math.abs(data[i] - color[0]) > tolerance ||
            Math.abs(data[i + 1] - color[1]) > tolerance ||
            Math.abs(data[i + 2] - color[2]) > tolerance
          ) {
            continue;
          }
          left = Math.min(left, x);
          right = Math.max(right, x);
          top = Math.min(top, y);
          bottom = Math.max(bottom, y);
        }
      }
      assert(right >= left && bottom >= top, `Color ${color} not found in ${name}`);
      const pixels = { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
      result.push({ ref: n.id, bounds: n.bounds, pixels });
      for (const key of Object.keys(pixels)) {
        assert(Math.abs(pixels[key] - n.bounds[key]) <= 2, JSON.stringify({ name, result }));
      }
    }
    check(native, [252, 231, 188]);
    if (tag) {
      check(
        nodes.find((n) => n.testId === "marker"),
        index === 0 ? [232, 19, 88] : [0, 115, 203],
      );
    }
  }
  return result;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { key, full, png } = JSON.parse(readFileSync(0, "utf8"));
  const measurements = verifyPixels(key, full, Buffer.from(png, "base64"), "ios");
  process.stdout.write(JSON.stringify(measurements));
}
