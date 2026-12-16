import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { writeReview } from "../review.mjs";

const [dir, evidence] = process.argv.slice(2);
const read = (folder, key) => JSON.parse(readFileSync(join(folder, `${key}.json`), "utf8"));
const image = (key) => join(dir, `${key}.png`);
const { device, xcode, minOS, system } = read(dir, "environment");
const original = read(evidence, "environment");
for (const field of ["id", "model", "osVersion"])
  assert.equal(original.device[field], device[field]);
assert.equal(original.xcode, xcode);
assert.equal(original.minOS, minOS);
const touches = read(evidence, "touch");
const frozen = read(evidence, "points");
assert.deepEqual(read(dir, "points"), frozen);
const trials = Object.keys(frozen)
  .sort()
  .flatMap((scene) => frozen[scene].map((p) => ({ scene, ...p })));
assert.equal(trials.length, 47);
assert.deepEqual(
  touches.map(({ actual, scroll, ...p }) => {
    assert(actual);
    if (["vertical", "control"].includes(p.operation)) {
      assert(
        scroll.hittableBefore && Number.isFinite(scroll.before) && Number.isFinite(scroll.after),
      );
      assert.equal(scroll.before !== scroll.after, actual.includes("滚动"));
      if (p.operation === "control") assert(!scroll.hittableAfter);
    }
    return p;
  }),
  trials,
);
const cases = [];
const flatten = (roots) => roots.flatMap((n) => [n, ...flatten(n.children ?? [])]);
const { scale } = read(dir, "mixed").screen;

function inputRef(nodes, { scene, expected, operation, x, y }) {
  const targets = nodes.filter((n) => {
    if (operation === "control") return n.actions.includes("scroll");
    if (scene === "gestures") {
      const box = n.bounds;
      return (
        n.testId && (box.x + box.width / 2) / scale === x && (box.y + box.height / 2) / scale === y
      );
    }
    if (!n.actions.includes("click")) return false;
    if (scene === "shapes")
      return n.testId === expected.replace(/上层$/, "-shape").replace(/底层$/, "-base");
    return flatten([n]).some((label) => label.text === expected);
  });
  assert.equal(targets.length, 1, `${scene} / ${expected}`);
  return targets[0].id;
}

function sample(key, label, description, verify) {
  const full = read(dir, key);
  const yaml = readFileSync(join(dir, `${key}.yaml`), "utf8");
  const { snapshotId, snapshotPath } = parse(yaml);
  const { query, find, expanded } = read(dir, `${key}.cli`);
  const nodes = flatten(full.tree);
  const pages = flatten(full.pages);
  const ids = new Map([...nodes, ...pages].map((n) => [n.id, n]));
  const match = find.matches[0];
  assert.equal(full.snapshotId, snapshotId);
  assert.equal(full.screen.scale, scale);
  assert.equal(ids.size, nodes.length + pages.length);
  assert.deepEqual(
    new Set(Object.keys(expanded)),
    new Set([match.ref, ...pages.map((p) => `@${p.id}`)]),
  );
  for (const result of [find, ...Object.values(expanded)]) {
    assert.equal(result.snapshotId, snapshotId);
    assert.equal(result.snapshotPath, snapshotPath);
  }
  for (const [ref, result] of Object.entries(expanded)) {
    const item = ids.get(Number(ref.slice(1)));
    assert.deepEqual(result.tree, [item.rootId ? ids.get(item.rootId) : item]);
  }
  for (const n of nodes) {
    if (n.visibility?.kind === "blocked") assert(ids.get(n.visibility.byId)?.origin);
    for (const b of n.ext?.occlusion?.blockers ?? []) assert(ids.get(b.byId)?.origin);
    if (n.origin !== "swiftui") continue;
    assert(
      ["layout", "drawing", "mount", "children", "shared", "unknown"].includes(n.ext?.geometry),
    );
    if (n.ext.geometry === "unknown") assert(n.bounds.width === 0 && n.bounds.height === 0);
  }
  const unique = (field, value) => {
    const matches = nodes.filter((n) => n[field] === value);
    assert.equal(matches.length, 1, `${key} / ${value}`);
    return matches[0];
  };
  const hits = touches.filter((t) => t.scene === key);
  const correct = hits.filter((t) => t.actual === t.expected).length;
  const outcome = hits.length ? `预测一致 ${correct}/${hits.length}。 ` : "";
  const state = {
    key,
    label,
    full,
    yaml,
    touches: hits,
    inputRefs: hits.map((hit) => inputRef(nodes, hit)),
    png: readFileSync(image(key)).toString("base64"),
    cli: { query, match, expanded: Object.keys(expanded) },
    expected: outcome + description,
  };
  verify({
    state,
    nodes,
    pages,
    byId: (id) => unique("testId", id),
    text: (value) => unique("text", value),
  });
  console.log(key, snapshotId, match.ref, pages.length, "pages", outcome);
  return state;
}

function add(id, title, group, ...states) {
  cases.push({ id, title, group, states });
}
function checkGeometry(state, id) {
  const result = execFileSync(
    "magick",
    [
      image(state.key),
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
      const [width, height, x, y] = m.slice(1, 5).map(Number);
      return { width, height, x, y };
    })
    .sort((a, b) => a.y - b.y);
  const { bounds } = flatten(state.full.tree).find((n) => n.id === id);
  const pixels = shapes[0];
  assert(pixels);
  const delta = Math.max(...Object.keys(bounds).map((k) => Math.abs(pixels[k] - bounds[k])));
  assert(delta <= 2, `Unexpected interop bounds ${JSON.stringify({ pixels, bounds })}`);
  state.measurements = [{ ref: id, bounds, pixels }];
}

function mixed({ byId, text, pages, nodes, state }) {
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
  ]) {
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
  assert.equal(text("下层标题").visibility.byId, byId("overlay-target").id);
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
      image(state.key),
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
  const [w, h, x, y] = ink.split(/[x+]/).map(Number);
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

add(
  "mixed",
  "UIKit 与 SwiftUI 双向嵌套",
  "ComposeActivity",
  sample(
    "mixed",
    "普通",
    "提交按钮被透明 UIView 拦截。同位置原生文本按层级回挂。下层标题被输入框拦截，搜索提示保留。",
    mixed,
  ),
);
add(
  "transform",
  "缩放与旋转",
  "ComposeActivity",
  sample(
    "transform",
    "缩放与旋转",
    "横向缩放 0.75，旋转 5°。对照首个绿色 UILabel 的截图矩形与 SwiftUI 挂载点。",
    mixed,
  ),
);

add(
  "profile",
  "文本、输入与合并语义",
  "A02 · A18 · A19 · A21",
  sample(
    "profile",
    "资料页",
    "区分正文、标签、输入值和提示。合并语义的子文本仍在原始树中。",
    ({ byId, text, nodes }) => {
      assert.equal(text("正文与描述不同").label, "独立描述");
      assert.equal(byId("a18-input").hint, "姓名");
      assert.equal(byId("a18-input").text, "alice");
      assert.deepEqual(byId("save_profile").actions, ["click"]);
      assert(flatten([byId("a21-merged")]).includes(text("合并子文本")));
      assert(
        nodes.some(
          (n) =>
            !n.testId &&
            n.actions.includes("click") &&
            flatten([n]).includes(text("没有标识的按钮")),
        ),
      );
    },
  ),
);

add(
  "nested",
  "多个宿主与原生按钮",
  "A05 · A06 · A07 · A08",
  sample(
    "nested",
    "嵌套",
    "外层 SwiftUI 嵌入原生控制器，内层 SwiftUI 再嵌入 UILabel。",
    ({ byId, text, pages }) => {
      assert(pages.length >= 3);
      assert.equal(byId("back_btn").origin, "uikit");
      assert.deepEqual(byId("back_btn").actions, ["click"]);
      assert.equal(byId("a07-inner").origin, "swiftui");
      assert.equal(text("再次嵌入 UIKit").origin, "uikit");
    },
  ),
);

for (const [id, title, group, before, after, check] of [
  [
    "state",
    "动态内容与开关",
    "A14–A16",
    "初始",
    "变化后",
    ({ byId, text, nodes, state }, changed) => {
      const row = (id) => state.yaml.split("\n").find((line) => line.includes(`id="${id}"`));
      assert(row("a16-checked").includes(changed ? ", unchecked" : ", checked"));
      assert.equal(row("a16-action").includes("disabled"), changed);
      assert.equal(byId("a16-checked").state.checked, !changed);
      assert.equal(byId("a16-action").state.enabled, !changed);
      assert.equal(
        nodes.some((n) => n.text === "动态节点：存在"),
        !changed,
      );
      text(`当前值：${Number(changed)}`);
    },
  ],
  [
    "lazy",
    "懒加载与缓存行",
    "A23",
    "初始",
    "滚动后",
    ({ byId, nodes }, changed) => {
      const viewport = byId("a23-list").bounds;
      assert(
        nodes.some(
          (n) =>
            n.bounds.height === 50 * 48 * scale &&
            Math.abs(n.bounds.y - viewport.y + (changed ? 480 : 0) * scale) <= 1,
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
    "混合滚动与部分裁剪",
    "A24–A26",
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
    "模态页面",
    "A31",
    "展示前",
    "展示后",
    ({ pages, nodes, text }, changed) => {
      assert.equal(pages.length, changed ? 2 : 1);
      const button = nodes.find(
        (n) => n.actions.includes("click") && flatten([n]).includes(text("打开弹窗")),
      );
      assert.equal(button.visibility?.kind, changed ? "blocked" : undefined);
      if (changed) text("SwiftUI Dialog");
    },
  ],
  [
    "focus",
    "输入框焦点",
    "A32",
    "聚焦前",
    "聚焦后",
    ({ text, state }, changed) => {
      assert.equal(state.yaml.includes("focused"), changed);
      const input = text("alice");
      assert.equal(input.state.focused, changed);
      assert(input.actions.includes("setText"));
    },
  ],
]) {
  const states = [before, after].map((label, index) =>
    sample(id + (index ? "-after" : ""), label, `${title} · ${label}`, (ctx) =>
      check(ctx, index === 1),
    ),
  );
  add(id, title, group, ...states);
}

add(
  "overlay",
  "同宿主的按钮遮挡",
  "A29",
  sample("overlay", "重叠", "下层按钮的手势区域被上层完整覆盖。", ({ byId }) => {
    assert.equal(byId("a29-under").visibility.byId, byId("a29-over").id);
    assert.equal(byId("a29-under").ext.occlusion.coverage, "full");
    assert(!byId("a29-over").visibility);
    for (const id of ["a29-under", "a29-over"]) assert.deepEqual(byId(id).actions, ["click"]);
  }),
);

add(
  "layers",
  "层级反转与点击穿透",
  "A29",
  sample(
    "layers",
    "层级",
    "先声明的按钮通过 zIndex 置顶。关闭命中测试的上层允许触摸穿透。",
    ({ byId, text }) => {
      assert.equal(byId("lowered").visibility.byId, byId("raised").id);
      assert.equal(byId("pass-top").ext.allowsHitTesting, false);
      for (const id of ["pass-base", "decoration-base", "wide", "edge", "raised"])
        assert(!byId(id).visibility);
      assert(text("左侧按钮").bounds.width < byId("wide").bounds.width);
    },
  ),
);
add(
  "regions",
  "部分遮挡与孔洞",
  "A29",
  sample(
    "regions",
    "差集",
    "局部未遮挡区域只用于选择候选点。点击对照行查看预测控件和输入坐标，实际回调由独立应用记录。",
    ({ nodes, text }) => {
      const button = (title) =>
        nodes.find((n) => n.actions.includes("click") && flatten([n]).includes(text(title)));
      for (const [title, widths] of [
        ["中央下方", [80, 80]],
        ["边缘下方", [168]],
        ["窄条下方", [6, 6]],
        ["孔洞下方", [120]],
      ]) {
        const candidate = button(title);
        assert.equal(candidate.ext.occlusion.coverage, "partial");
        assert(!candidate.visibility);
        assert.deepEqual(
          candidate.ext.occlusion.remaining.map((r) => r.width / scale),
          widths,
        );
      }
      assert.equal(button("联合下方").visibility.kind, "blocked");
      assert.equal(button("联合下方").ext.occlusion.blockers.length, 2);
      assert.equal(button("孔洞下方").ext.occlusion.remaining[0].height, 24 * scale);
      const circle = button("圆形下方").ext.occlusion;
      assert.equal(circle.coverage, "path");
      assert.equal(
        nodes.find((n) => n.id === circle.blockers[0].byId).ext.hitPath.clip.height,
        72 * scale,
      );
    },
  ),
);
add(
  "geometry",
  "复合标签与重复文本",
  "布局",
  sample(
    "geometry",
    "复合按钮",
    "对照按钮外框和两个子标签。底部两个同名标签分别定位。",
    ({ byId, text, nodes }) => {
      const compound = byId("compound");
      assert.deepEqual(compound.actions, ["click"]);
      const left = text("名称").bounds;
      const right = text("详情").bounds;
      assert(
        left.x + left.width < right.x && right.x + right.width - left.x < compound.bounds.width,
      );
      assert(
        nodes.some(
          (n) =>
            n.ext?.geometry === "children" &&
            n.bounds.x === left.x &&
            Math.abs(n.bounds.width - (right.x + right.width - left.x)) <= 1,
        ),
      );
      const repeated = nodes.filter((n) => n.text === "重复");
      assert.equal(repeated.length, 2);
      assert.notEqual(repeated[0].bounds.x, repeated[1].bounds.x);
    },
  ),
);

add(
  "shapes",
  "自定义形状与填充",
  "命中路径",
  sample(
    "shapes",
    "路径",
    "从普通启动快照重建路径。相同双椭圆路径在奇偶和非零填充规则下，中心命中不同控件。",
    ({ byId, state }) => {
      assert.equal(state.touches.length, 12);
      for (const name of ["菱形", "奇偶环", "非零环", "曲线"]) {
        const top = byId(`${name}-shape`);
        const lower = byId(`${name}-base`);
        assert.equal(top.ext.hitPath.evenOdd, name === "奇偶环");
        assert.equal(lower.ext.occlusion.blockers[0].byId, top.id);
        assert(!lower.visibility);
      }
      assert(byId("曲线-shape").ext.hitPath.elements.some((e) => e.verb === "C"));
    },
  ),
);
add(
  "gestures",
  "优先级、组合手势与滚动",
  "手势竞争",
  sample(
    "gestures",
    "手势",
    "按声明和样例操作推测回调。纵拖行从子视图开始，列表对照行从普通内容开始。选择对应行查看列表首项的位移。",
    ({ state }) => {
      assert.equal(state.touches.length, 13);
    },
  ),
);
assert.equal(cases.length, 15);
assert.equal(cases.flatMap((c) => c.states).length, 20);
assert.deepEqual(cases.flatMap((c) => c.states.flatMap((state) => state.touches)).length, 47);
const differences = touches.filter((t) => t.actual !== t.expected);
const summary = `15 个场景 · 20 份快照 · 输入记录 47/47 · 预测一致 ${touches.length - differences.length}/47`;
await writeReview(join(import.meta.dirname, `../mobileuse-ios-${device.osVersion}-review.html`), {
  title: "iOS 快照验收",
  device: device.model,
  os: `iOS ${device.osVersion}`,
  environment: { xcode, minOS, system },
  summary,
  cases,
});
console.log(summary, differences);
