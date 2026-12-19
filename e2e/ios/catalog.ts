import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { runDirectory } from "../shared/run.ts";
import { loadScenarios } from "../shared/scenarios.ts";
import { walk as flatten, type Item, type Json, one, type Rect } from "./fixture.ts";
import type { Touch } from "./interactions.ts";

export interface State {
  key: string;
  label: string;
  full: Json;
  yaml: string;
  png: string;
  touches: Touch[];
  inputRefs: number[];
  measurements?: { ref: number; bounds: Rect; pixels: Rect }[];
  cli: { query: string[]; match: Json; expanded: string[] };
  expected: string;
}
interface Context {
  state: State;
  nodes: Item[];
  pages: Item[];
  scale: number;
  byId: (key: string) => Item;
  text: (key: string) => Item;
}
interface Sample {
  key: string;
  label: string;
  verify: (ctx: Context) => void;
}
const checks = new Map<string, Sample[]>();
function add(id: string, label: string, verify: Sample["verify"]) {
  checks.set(id, [{ key: id, label, verify }]);
}
export function screenshotPath(key: string) {
  return join(runDirectory(), `${key}.png`);
}

function checkGeometry(state: State, id: number) {
  const result = execFileSync(
    "magick",
    [
      screenshotPath(state.key),
      "-alpha",
      "off",
      "-fuzz",
      "2%",
      "-fill",
      "black",
      "+opaque",
      "#14736b",
      "-fill",
      "white",
      "-opaque",
      "#14736b",
      "-define",
      "connected-components:verbose=true",
      "-connected-components",
      "8",
      "null:",
    ],
    { encoding: "utf8" },
  );
  const shapes = [...result.matchAll(/(\d+)x(\d+)\+(\d+)\+(\d+).*srgb\(255,255,255\)/g)]
    .map((m) => {
      const [width, height, x, y] = m.slice(1, 5).map(Number) as [number, number, number, number];
      return { width, height, x, y };
    })
    .sort((a, b) => a.y - b.y);
  const { bounds } = one(flatten(state.full.tree).filter((n) => n.id === id));
  const pixels = shapes[0];
  assert(pixels);
  const delta = Math.max(
    ...(Object.keys(bounds) as (keyof Rect)[]).map((k) => Math.abs(pixels[k] - bounds[k])),
  );
  assert(delta <= 2, `Unexpected interop bounds ${JSON.stringify({ pixels, bounds })}`);
  state.measurements = [{ ref: id, bounds, pixels }];
}

function mixed({ byId, text, pages, nodes, state }: Context) {
  assert(pages.length >= 3);
  assert.equal(nodes.filter((n) => n.testId).length, 13);
  const button = byId("submit");
  assert.deepEqual(button.actions, ["click"]);
  assert.equal(button.visibility?.kind, "blocked");
  assert(nodes.some((n) => n.id === button.visibility.byId && n.origin === "uikit"));
  assert(flatten([button]).includes(text("提交")));
  assert.equal(byId("input").text, "alice");
  assert.deepEqual(byId("input").actions, ["setText"]);
  assert.equal(byId("enabled").state.checked, true);
  assert.equal(byId("input").hint, "用户名");
  assert(byId("list").actions.includes("scroll"));
  assert.equal(byId("clipped").visibility?.direction, "below");
  for (const [id, title] of [
    ["interop", "内嵌原生文本"],
    ["partial", "部分裁剪"],
  ] as const) {
    const label = text(title);
    assert.equal(label.origin, "uikit");
    assert(!label.visibility);
    assert(flatten([byId(id)]).includes(label));
  }
  for (const title of ["重叠原生1", "重叠原生2"]) text(title);
  assert.equal(nodes.filter((n) => n.ext?.mountCandidates === 2).length, 2);
  checkGeometry(state, byId("interop").id);
  assert(!byId("search-hint").visibility);
  assert.equal(text("搜索设置").ext.placeholder, true);
  const underTitle = text("下层标题");
  const editor = byId("overlay-target");
  const coverage = underTitle.ext.occlusion;
  assert.equal(coverage.blockers[0].byId, editor.id);
  if (state.key === "transform") {
    assert(editor.ext.hitPath);
    assert.equal(coverage.coverage, "path");
    assert.deepEqual(coverage.remaining, [coverage.tested]);
    assert(!underTitle.visibility);
  } else {
    assert.equal(coverage.coverage, "full");
    assert.equal(underTitle.visibility.byId, editor.id);
  }
  assert.equal(button.ext.occlusion.blockers[0].source, "windowHitTest");
  assert.equal(text("提交").ext.geometry, "drawing");
  for (const index of [1, 2]) {
    const mount = flatten([byId(`overlap${index}`)]);
    assert(mount.includes(text(`重叠原生${index}`)));
    assert(mount.some((n) => n.ext?.mountSource === "stackOrder"));
  }
  const label = text("提交").bounds;
  const ink = execFileSync(
    "magick",
    [
      screenshotPath(state.key),
      "-alpha",
      "off",
      "-fuzz",
      "8%",
      "-fill",
      "black",
      "+opaque",
      "#0088ff",
      "-trim",
      "-format",
      "%wx%h%O",
      "info:",
    ],
    { encoding: "utf8" },
  );
  const [w, h, x, y] = ink.split(/[x+]/).map(Number) as [number, number, number, number];
  assert(
    w > 0 &&
      h > 0 &&
      x >= label.x &&
      y >= label.y &&
      x + w <= label.x + label.width &&
      y + h <= label.y + label.height,
  );
  assert(label.width < button.bounds.width);
  assert.equal(byId("overlay-target").state.focused, false);
}

add("mixed", "普通", mixed);
add("transform", "缩放与旋转", mixed);
add("profile", "资料页", ({ byId, text, nodes }) => {
  assert.equal(text("正文与描述不同").label, "独立描述");
  assert.equal(byId("profile-input").hint, "姓名");
  assert.equal(byId("profile-input").text, "alice");
  assert.deepEqual(byId("save_profile").actions, ["click"]);
  assert(flatten([byId("profile-merged")]).includes(text("合并子文本")));
  assert(
    nodes.some(
      (n) =>
        !n.testId && n.actions.includes("click") && flatten([n]).includes(text("没有标识的按钮")),
    ),
  );
});
add("nested", "嵌套", ({ byId, text, pages }) => {
  assert(pages.length >= 3);
  assert.equal(byId("back_btn").origin, "uikit");
  assert.deepEqual(byId("back_btn").actions, ["click"]);
  assert.equal(byId("nested-inner").origin, "swiftui");
  assert.equal(text("再次嵌入 UIKit").origin, "uikit");
});

const transitions: [string, string, string, (ctx: Context, changed: boolean) => void][] = [
  [
    "state",
    "初始",
    "变化后",
    ({ byId, text, nodes, state }, changed) => {
      const row = (id: string) =>
        one(state.yaml.split("\n").filter((line) => line.includes(`id="${id}"`)));
      assert(row("state-checked").includes(changed ? ", unchecked" : ", checked"));
      assert.equal(row("state-action").includes("disabled"), changed);
      assert.equal(byId("state-checked").state.checked, !changed);
      assert.equal(byId("state-action").state.enabled, !changed);
      assert.equal(
        nodes.some((n) => n.text === "动态节点：存在"),
        !changed,
      );
      text(`当前值：${Number(changed)}`);
    },
  ],
  [
    "lazy",
    "初始",
    "滚动后",
    ({ byId, nodes, scale }, changed) => {
      const viewport = byId("lazy-list").bounds;
      const top = viewport.y - (changed ? 10 : 0) * 48 * scale;
      const bottom = top + 50 * 48 * scale;
      // Each edge is rounded independently when converted to screen pixels.
      assert(
        nodes.some(
          ({ bounds }) =>
            Math.abs(bounds.y - top) <= 1 && Math.abs(bounds.y + bounds.height - bottom) <= 1,
        ),
      );
      const visible = nodes
        .filter((n) => n.text?.startsWith("懒加载项 ") && !n.visibility)
        .sort((a, b) => a.bounds.y - b.bounds.y);
      assert.deepEqual(
        visible.map((n) => n.text),
        Array.from({ length: 5 }, (_, i) => `懒加载项 ${i + (changed ? 10 : 0)}`),
      );
    },
  ],
  [
    "scroll",
    "顶部",
    "下方锚点",
    ({ text }, changed) => {
      assert.equal(text("顶部锚点").visibility?.direction, changed ? "above" : undefined);
      assert.equal(text("下方锚点").visibility?.direction, changed ? undefined : "below");
      assert.equal(text("末尾原生节点").visibility?.direction, changed ? undefined : "below");
      assert.equal(text("滚动中的原生节点").visibility?.direction, changed ? "above" : undefined);
    },
  ],
  [
    "sheet",
    "展示前",
    "展示后",
    ({ pages, nodes, text }, changed) => {
      assert.equal(pages.length, changed ? 2 : 1);
      const button = nodes.find(
        (n) => n.actions.includes("click") && flatten([n]).includes(text("打开弹窗")),
      );
      assert(button);
      assert.equal(button.visibility?.kind, changed ? "blocked" : undefined);
      if (changed) text("SwiftUI Dialog");
    },
  ],
  [
    "focus",
    "聚焦前",
    "聚焦后",
    ({ text, state }, changed) => {
      assert.equal(state.yaml.includes("focused"), changed);
      const input = text("alice");
      assert.equal(input.state.focused, changed);
      assert(input.actions.includes("setText"));
    },
  ],
];
for (const [id, before, after, check] of transitions) {
  checks.set(
    id,
    [before, after].map((label, index) => ({
      key: id + (index ? "-after" : ""),
      label,
      verify: (ctx) => check(ctx, index === 1),
    })),
  );
}

add("overlay", "重叠", ({ byId }) => {
  assert.equal(byId("overlay-under").visibility.byId, byId("overlay-over").id);
  assert.equal(byId("overlay-under").ext.occlusion.coverage, "full");
  assert(!byId("overlay-over").visibility);
  for (const id of ["overlay-under", "overlay-over"]) assert.deepEqual(byId(id).actions, ["click"]);
});

add("layers", "层级", ({ byId, text }) => {
  assert.equal(byId("lowered").visibility.byId, byId("raised").id);
  assert.equal(byId("pass-top").ext.allowsHitTesting, false);
  for (const id of ["pass-base", "decoration-base", "wide", "edge", "raised"])
    assert(!byId(id).visibility);
  assert(text("左侧按钮").bounds.width < byId("wide").bounds.width);
});
add("regions", "差集", ({ nodes, text, scale }) => {
  const button = (title: string) =>
    one(nodes.filter((n) => n.actions.includes("click") && flatten([n]).includes(text(title))));
  for (const [title, widths] of [
    ["中央下方", [80, 80]],
    ["边缘下方", [168]],
    ["窄条下方", [6, 6]],
    ["孔洞下方", [120]],
  ] as const) {
    const candidate = button(title);
    assert(candidate);
    assert.equal(candidate.ext.occlusion.coverage, "partial");
    assert(!candidate.visibility);
    assert.deepEqual(
      candidate.ext.occlusion.remaining.map((r: Rect) => r.width / scale),
      widths,
    );
  }
  assert.equal(button("联合下方").visibility.kind, "blocked");
  assert.equal(button("联合下方").ext.occlusion.blockers.length, 2);
  assert.equal(button("孔洞下方").ext.occlusion.remaining[0].height, 24 * scale);
  const circle = button("圆形下方").ext.occlusion;
  assert.equal(circle.coverage, "path");
  assert.equal(
    one(nodes.filter((n) => n.id === circle.blockers[0].byId)).ext.hitPath.clip.height,
    72 * scale,
  );
});
add("geometry", "复合按钮", ({ byId, text, nodes }) => {
  const compound = byId("compound");
  assert.deepEqual(compound.actions, ["click"]);
  const left = text("名称").bounds;
  const right = text("详情").bounds;
  assert(left.x + left.width < right.x && right.x + right.width - left.x < compound.bounds.width);
  assert(
    nodes.some(
      (n) =>
        n.ext?.geometry === "children" &&
        n.bounds.x === left.x &&
        Math.abs(n.bounds.width - (right.x + right.width - left.x)) <= 1,
    ),
  );
  const repeated = nodes.filter((n) => n.text === "重复");
  assert(repeated.length === 2 && repeated[0] && repeated[1]);
  assert.notEqual(repeated[0].bounds.x, repeated[1].bounds.x);
});

add("shapes", "路径", ({ byId, state }) => {
  assert.equal(state.touches.length, 12);
  for (const name of ["菱形", "奇偶环", "非零环", "曲线"]) {
    const top = byId(`${name}-shape`);
    const lower = byId(`${name}-base`);
    assert.equal(top.ext.hitPath.evenOdd, name === "奇偶环");
    assert.equal(lower.ext.occlusion.blockers[0].byId, top.id);
    assert(!lower.visibility);
  }
  assert(byId("曲线-shape").ext.hitPath.elements.some((e: { verb: string }) => e.verb === "C"));
});
add("gestures", "手势", ({ state }) => {
  assert.equal(state.touches.length, 13);
});

export const catalog = loadScenarios("ios", "ios")
  .filter((scene) => scene.report)
  .map((scene) => {
    const samples = checks.get(scene.id);
    assert(samples, `Missing checks for ${scene.id}`);
    return { ...scene, samples };
  });
assert.equal(catalog.length, checks.size);
