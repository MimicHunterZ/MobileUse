import { readFileSync } from "node:fs";
import { checkJson } from "@mimichunterz/mobileuse-snapshot-test";
import { beforeAll, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import {
  APP_ID,
  adb,
  demoApp,
  device,
  flatten,
  fullSnapshot,
  launch,
  mobileuse,
  mobileuseJson,
  requireNode,
  setupDemo,
  sleep,
  tapNode,
  tree,
} from "./demo.ts";

setupDemo();

beforeAll(async () => {
  await launch();
});
const refRange = (yaml: string) => {
  const refs = [...yaml.matchAll(/ @(\d+)\b/g)].map((m) => Number(m[1]));
  return { min: Math.min(...refs), max: Math.max(...refs) };
};
it("keeps the original find reference across background rejection and resume", async () => {
  const { pid } = demoApp();
  const first = mobileuseJson("find", "--id", "input_user").body.data;
  const ref = first.matches[0].ref;
  const initial = parseYaml(tree(ref));
  expect(initial.snapshotPath).not.toBe(first.snapshotPath);
  const file = readFileSync(first.snapshotPath, "utf8");
  expect(mobileuseJson("key", "HOME", "--app", APP_ID).body.data).toMatchObject({
    deviceId: device,
    via: "adb",
    delivery: "sent",
    key: "HOME",
  });
  try {
    await expect.poll(demoApp, { timeout: 10_000 }).toMatchObject({ pid, foreground: false });
    await expect
      .poll(() => adb(device, "shell", "dumpsys", "window").match(/mCurrentFocus=.*/)?.[0])
      .not.toContain(APP_ID);
    expect(mobileuseJson("find", "--id", "input_user").body.error?.code).toBe("APP_NOT_FOREGROUND");
    expect(mobileuseJson("tap", ref).body.error).toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { delivery: "not_sent" },
    });
    expect(mobileuseJson("key", "ENTER", "--app", APP_ID).body.error).toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { delivery: "not_sent" },
    });
    expect(mobileuseJson("tree", ref, "--format", "json").body.error?.code).toBe(
      "APP_NOT_FOREGROUND",
    );
    expect(mobileuseJson("tree", "--format", "json").body.error?.code).toBe("APP_NOT_FOREGROUND");
    expect(readFileSync(first.snapshotPath, "utf8")).toBe(file);
    adb(
      device,
      "shell",
      "am",
      "start",
      "-W",
      "--activity-single-top",
      "-n",
      `${APP_ID}/.MainActivity`,
    );
    await expect.poll(demoApp, { timeout: 10_000 }).toMatchObject({ pid, foreground: true });
    const resumed = mobileuseJson("find", "--id", "input_user").body.data;
    expect(resumed.matches).toEqual(first.matches);
    expect(resumed.snapshotId).not.toBe(initial.snapshotId);
    expect(fullSnapshot().snapshotId).not.toBe(resumed.snapshotId);
    expect(tree(ref)).toContain(`EditText ${ref}`);
  } finally {
    await launch();
  }
});

it("defaults to compact text and resolves the same page as text, YAML and JSON", () => {
  const current = mobileuse("tree");
  expect(current.code, current.stdout).toBe(0);
  expect(current.stdout).toMatch(/\ntree:\nDecorView @\d+/);
  expect(current.stdout).not.toContain(" folded");
  const match = current.stdout.match(/MainActivity (@\d+) root=@(\d+)/);
  if (!match?.[1]) throw new Error(current.stdout);
  const page = match[1];
  const yaml = parseYaml(tree(page));
  const text = mobileuse("tree", page);
  const explicit = mobileuse("tree", page, "--format", "text");
  expect(text.code, text.stdout).toBe(0);
  expect(explicit.code, explicit.stdout).toBe(0);
  expect(text.stdout.split("\ntree:\n")[1]).toBe(explicit.stdout.split("\ntree:\n")[1]);
  expect(text.stdout).toContain(`DecorView @${match[2]}`);
  const json = mobileuseJson("tree", page, "--format", "json").body.data;
  expect(json.tree[0].id).toBe(Number(match[2]));
  const ids = [yaml.snapshotId, json.snapshotId];
  for (const view of [current, text, explicit]) {
    const id = /^snapshotId: (.+)$/m.exec(view.stdout)?.[1];
    const path = /^snapshotPath: (.+)$/m.exec(view.stdout)?.[1];
    if (!id || !path) throw new Error(view.stdout);
    expect(JSON.parse(readFileSync(path, "utf8")).snapshotId).toBe(id);
    ids.push(id);
  }
  expect(new Set(ids).size).toBe(5);
});

it("tree: valid YAML, separated text fields, label omitted when equal to text", () => {
  const yaml = tree();
  const parsed = parseYaml(yaml) as { snapshotId: string; tree: unknown[] };
  expect(parsed.tree.length).toBeGreaterThan(0);
  expect(yaml).not.toContain("bounds");
  expect(yaml).toMatch(/ImageButton @\d+ \[id="back_btn", label="返回", (?:focused, )?click\]/);
  expect(yaml).toMatch(/EditText @\d+ \[id="input_user", hint="用户名", [^\]]*setText\]: "alice"/);
  expect(yaml).toMatch(/TextView @\d+: "帮助"/);
  expect(yaml).not.toContain('label="帮助"');
  expect(yaml).toMatch(/\+\d+ folded/);
  expect(yaml).toMatch(/\+\d+ below/);
});

it("writes a fresh complete file for each depth, page and search view", () => {
  const view = parseYaml(tree("--depth", "1"));
  const full = JSON.parse(readFileSync(view.snapshotPath, "utf8"));
  expect(full.snapshotId).toBe(view.snapshotId);
  expect(full.tree[0].children.length).toBeGreaterThan(0);
  const page = full.pages[0];
  const sub = mobileuseJson("tree", `@${page.id}`, "--format", "json").body.data;
  expect(sub.tree[0].id).toBe(page.rootId);
  const found = mobileuseJson("find", "--id", "input_user").body.data;
  const views = [view, sub, found, parseYaml(tree())];
  expect(new Set(views.map((data) => data.snapshotPath)).size).toBe(views.length);
  expect(new Set(views.map((data) => data.snapshotId)).size).toBe(views.length);
  for (const data of views) {
    const saved = JSON.parse(readFileSync(data.snapshotPath, "utf8"));
    expect(saved.snapshotId).toBe(data.snapshotId);
    expect(saved.tree[0].id).toBe(page.rootId);
    expect(saved.tree[0].children.length).toBeGreaterThan(0);
    expect(saved.pages[0]).toMatchObject({ id: page.id, rootId: page.rootId });
  }
  checkJson(JSON.parse(readFileSync(view.snapshotPath, "utf8")), full);
});

it("routes adapter, provider and accessibility nodes into the same snapshot", () => {
  const data = mobileuseJson("tree", "--full", "--format", "json").body.data;
  const nodes = flatten(data.tree);
  expect(nodes.find((n) => n.text === "会员专属")).toMatchObject({
    origin: "view",
    source: "adapter:CustomBadgeViewAdapter",
    ext: { badgeType: "VipBadgeView" },
  });
  expect(nodes.find((n) => n.testId === "tag_vip")).toMatchObject({
    origin: "view",
    source: "adapter:BadgeTagAdapter",
  });
  expect(nodes.find((n) => n.testId === "canvas_cta")).toMatchObject({
    origin: "mock-canvas",
    actions: ["click"],
  });
  const bar = nodes.find((n) => n.text === "Q1营收");
  expect(bar).toMatchObject({ origin: "a11y", actions: ["click"] });
  expect(tree(`@${bar?.id}`, "--full")).toContain("Q1营收");
  expect(new Set(nodes.map((n) => n.id)).size).toBe(nodes.length);
});

it("keeps the same page, control and virtual child numbers across full and partial captures", () => {
  const first = fullSnapshot();
  const second = fullSnapshot();
  expect(second.snapshotId).not.toBe(first.snapshotId);
  expect(second.pages[0]).toMatchObject({ id: first.pages[0].id, rootId: first.pages[0].rootId });
  for (const id of ["input_user", "tag_vip", "canvas_cta"]) {
    const control = requireNode(
      flatten(first.tree).find((node) => node.testId === id),
      id,
    );
    const ref = `@${control.id}`;
    expect(flatten(second.tree).find((node) => node.testId === id)?.id).toBe(control.id);
    expect(mobileuseJson("find", "--id", id).body.data.matches[0].ref).toBe(ref);
    const sub = mobileuseJson("tree", ref, "--full", "--format", "json").body.data;
    expect(sub.tree[0]).toMatchObject({ id: control.id, testId: id });
  }
  const secondRange = refRange(tree());
  const beyond = mobileuseJson("tree", `@${secondRange.max + 10_000}`);
  expect(beyond.code).toBe(3);
  expect(beyond.body.error?.code).toBe("NOT_FOUND");
});

it("find: text / --id / --class, compressed and offscreen nodes included", () => {
  const yaml = tree();
  const backRef = /ImageButton @(\d+)/.exec(yaml)?.[1];

  const byText = mobileuseJson("find", "返回").body;
  expect(byText.ok).toBe(true);
  expect(byText.data.matches).toContainEqual(
    expect.objectContaining({
      ref: `@${backRef}`,
      className: "ImageButton",
      label: "返回",
      testId: "back_btn",
    }),
  );

  const byId = mobileuseJson("find", "--id", "input_user").body.data.matches;
  expect(byId).toHaveLength(1);
  expect(byId[0]).toMatchObject({ className: "EditText", text: "alice", hint: "用户名" });

  const offscreen = mobileuseJson("find", "列表项 #20", "--exact").body.data.matches;
  expect(offscreen).toHaveLength(1);
  expect(offscreen[0].visibility).toMatch(/^offscreen/);

  const frames = mobileuseJson("find", "--class", "FrameLayout").body.data.matches;
  expect(frames.length).toBeGreaterThanOrEqual(6);

  expect(mobileuseJson("find").code).toBe(2);
});

it("App restart: old refs are STALE_REF and numbering keeps increasing", async () => {
  const before = refRange(tree());
  await launch();
  const stale = mobileuseJson("tree", `@${before.min}`);
  expect(stale.code).toBe(3);
  expect(stale.body.error?.code).toBe("STALE_REF");
  const after = refRange(tree());
  expect(after.min).toBeGreaterThan(before.max);
});

it("reports loss of window focus without hiding the application tree", async () => {
  await launch(["--ez", "unfocused", "true"]);
  const yaml = parseYaml(tree());
  const full = JSON.parse(readFileSync(yaml.snapshotPath, "utf8"));
  expect(yaml.hasWindowFocus).toBe(false);
  expect(full.screen.hasWindowFocus).toBe(false);
  expect(full.tree.length).toBeGreaterThan(0);
});

it("applies ancestor transforms, ignores focus-only overlays and scopes virtual IDs", async () => {
  await launch(["--ez", "geometry", "true"]);
  const nodes = flatten(mobileuseJson("tree", "--full", "--format", "json").body.data.tree);
  const target = nodes.find((n) => n.text === "覆盖目标");
  expect(target?.bounds).toMatchObject({ width: 120, height: 90 });
  const blocker = target?.visibility;
  if (blocker?.kind !== "blocked") throw new Error("expected transparent overlay");
  expect(nodes.find((n) => n.id === blocker.byId)?.visibility?.kind).toBe("hidden");
  const bars = nodes.filter((n) => n.origin === "a11y");
  expect(bars.map((n) => n.text)).toEqual(["图表甲", "图表乙"]);
  expect(new Set(bars.map((n) => n.id)).size).toBe(2);
});

it.each([false, true])(
  "captures mixed Compose and AndroidView nodes with transform=%s",
  async (transform) => {
    await launch(["--ez", "transform", String(transform)], ".debug.ComposeActivity");
    const yaml = tree();
    const { snapshotPath, snapshotId } = parseYaml(yaml);
    const nodes = flatten(JSON.parse(readFileSync(snapshotPath, "utf8")).tree);
    const byTag = (tag: string) => nodes.find((n) => n.testId === tag);
    expect(requireNode(byTag("search-hint"), "search-hint").visibility).toBeUndefined();
    expect(byTag("under-title")?.visibility).toMatchObject({
      kind: "blocked",
      byId: requireNode(byTag("overlay-target"), "overlay-target").id,
    });
    const button = byTag("submit");
    expect(button).toMatchObject({
      simpleName: "Compose.Button",
      origin: "compose",
      actions: ["click"],
      visibility: { kind: "blocked", inferred: true },
    });
    expect(button?.text).toBeUndefined();
    expect(button?.children?.[0]?.text).toBe("提交");
    expect(byTag("input")?.actions).toContain("setText");
    expect(byTag("input")?.text).toBe("alice");
    expect(byTag("enabled")?.state.checked).toBe(true);
    expect(byTag("list")?.state.scrollable).toBe(true);
    expect(byTag("clipped")?.visibility).toMatchObject({ kind: "offscreen", direction: "below" });
    for (const [tag, text] of [
      ["interop", "内嵌原生文本"],
      ["partial", "部分裁剪"],
    ] as const) {
      const mount = byTag(tag);
      const native = mount?.children?.[0];
      expect(native).toMatchObject({ text, origin: "view" });
      expect(native?.bounds).toEqual(mount?.bounds);
      expect(native?.visibility).toBeUndefined();
    }
    const mount = requireNode(byTag("interop")?.children?.[0], "embedded View");
    const embedded = mobileuseJson("tap", `@${mount.id}`);
    expect(embedded.body, JSON.stringify(embedded.body.error)).toMatchObject({
      ok: true,
      data: {
        ui: { kind: "diff", baseSnapshotId: snapshotId },
        target: `@${mount.id}`,
        delivery: "sent",
      },
    });
    const { x, y, width, height } = mount.bounds;
    const point = embedded.body.data.point;
    if (transform) {
      expect(mount.hitPath).toBeDefined();
      expect(point.x).toBeGreaterThanOrEqual(Math.max(0, x));
      expect(point.x).toBeLessThan(x + width);
      expect(point.y).toBeGreaterThanOrEqual(y);
      expect(point.y).toBeLessThan(y + height);
    } else {
      expect(point).toEqual({ x: Math.floor(x + width / 2), y: Math.floor(y + height / 2) });
    }
    for (const index of [1, 2]) {
      const text = `重叠原生${index}`;
      expect(nodes.filter((n) => n.text === text)).toHaveLength(1);
      expect(byTag(`overlap${index}`)?.children?.[0]).toMatchObject({ origin: "view", text });
    }
    const find = mobileuseJson("find", "--id", "submit").body.data;
    expect(find.snapshotId).not.toBe(embedded.body.data.ui.snapshotId);
    expect(find.matches[0].ref).toBe(`@${button?.id}`);
    const sub = tree(find.matches[0].ref, "--full");
    expect(parseYaml(sub).snapshotPath).not.toBe(find.snapshotPath);
    expect(sub).toContain("提交");
  },
);

it("dialog: lower window collapses as blocked", async () => {
  await launch(["--ez", "show_dialog", "true"]);
  await sleep(800);
  const yaml = tree();
  expect(yaml).toMatch(/DecorView @\d+ \[blocked\?? by @\d+, \+\d+ nodes\]/);
  expect(yaml).toContain("确认操作");
});

it("ScrollView omits offscreen rows in compact output and marks captured rows in full output", async () => {
  await launch(["--es", "scene", "scroll/native"], ".debug.CaseScenarioActivity");
  const compact = tree();
  expect(compact).not.toContain("原生列表项 30");
  expect(compact).toMatch(/\+\d+ below/);

  const full = mobileuseJson("tree", "--full", "--format", "json").body.data;
  const row = flatten(full.tree).find((node) => node.text === "原生列表项 30");
  expect(row?.visibility).toEqual({ kind: "offscreen", direction: "below" });

  await launch(["--es", "scene", "scroll/lazy"], ".debug.CaseScenarioActivity");
  const lazy = mobileuseJson("tree", "--full", "--format", "json").body.data;
  expect(flatten(lazy.tree).some((node) => node.testId === "scroll-lazy-item-50")).toBe(false);
});

async function nativeCase(id: string) {
  await launch(["--es", "scene", id], ".debug.CaseScenarioActivity");
  const yaml = tree();
  const { snapshotId, snapshotPath } = parseYaml(yaml);
  const full = JSON.parse(readFileSync(snapshotPath, "utf8"));
  expect(full.snapshotId).toBe(snapshotId);
  const nodes = flatten(full.tree);
  const named = (name: string) =>
    requireNode(
      nodes.find((n) => [n.label, n.text, n.hint].includes(name)),
      name,
    );
  return { yaml, nodes, named, snapshotId };
}

it("native capabilities distinguish editable fields, read-only buffers and checked text", async () => {
  const { yaml, named } = await nativeCase("semantics/editability");
  for (const title of ["可编辑", "自定义输入"]) {
    const field = named(title);
    expect(field.actions).toContain("setText");
    expect(yaml).toMatch(new RegExp(`@${field.id} [^\\n]*setText`));
  }
  for (const title of ["只读", "禁用"]) {
    const field = named(title);
    expect(field.state.enabled).toBe(title !== "禁用");
    expect(field.actions).not.toContain("setText");
    expect(yaml).not.toMatch(new RegExp(`@${field.id} [^\\n]*setText`));
  }
  if (Number(adb(device, "shell", "getprop", "ro.build.version.sdk")) >= 36) {
    const partial = named("部分勾选");
    expect(partial.state.checked).toBeUndefined();
    expect(yaml).not.toMatch(new RegExp(`@${partial.id} [^\\n]*checked`));
  }
  const check = named("备用通知");
  expect(check.state.checked).toBe(false);
  expect(check.label).toBeUndefined();
  expect(yaml).toContain(`@${check.id} [unchecked`);
  tapNode(check);
  const changed = flatten(fullSnapshot().tree).find((n) => n.text === "备用通知");
  expect(changed?.state.checked).toBe(true);
  expect(changed?.label).toBe("已开启备用通知");
  tapNode(requireNode(changed, "enabled backup notifications"));
  const restored = flatten(fullSnapshot().tree).find((n) => n.text === "备用通知");
  expect(restored?.state.checked).toBe(false);
  expect(restored?.label).toBeUndefined();
});

it("native capabilities retain deep virtual descendants and terminate back edges", async () => {
  const { yaml, nodes, named, snapshotId } = await nativeCase("extensions/deep-tree");
  const branch = nodes.filter((node) => node.origin === "a11y");
  expect(branch).toHaveLength(32);
  const leaf = named("末级目录");
  expect(leaf.actions).toEqual(["click"]);
  expect(yaml).toContain(`@${leaf.id} [click`);
  const found = mobileuseJson("find", "末级目录", "--exact").body.data;
  expect(found.snapshotId).not.toBe(snapshotId);
  expect(found.matches.map((m: { ref: string }) => m.ref)).toEqual([`@${leaf.id}`]);
  const expanded = mobileuseJson("tree", `@${branch[0]?.id}`, "--full", "--format", "json").body
    .data;
  expect(expanded.snapshotId).not.toBe(found.snapshotId);
  expect(flatten(expanded.tree).at(-1)?.id).toBe(leaf.id);
});

it("native capabilities separate declared containers, scroll actions and class names", async () => {
  const { named, yaml } = await nativeCase("scroll/boundaries");
  expect(named("静态标题").state.scrollable).toBeUndefined();
  expect(named("静态标题").actions).not.toContain("scroll");
  for (const title of ["空容器", "短内容", "滚动容器声明"]) {
    expect(named(title).state.scrollable).toBe(true);
    expect(named(title).actions).not.toContain("scroll");
  }
  const strip = named("横向内容");
  expect(strip.state.scrollable).toBe(true);
  expect(strip.actions).toContain("scroll");
  expect(yaml).toMatch(new RegExp(`@${strip.id} [^\\n]*scroll`));
  expect(named("列 12").visibility).toMatchObject({ kind: "offscreen", direction: "right" });
  tapNode(named("滚到末列"));
  const end = flatten(fullSnapshot().tree);
  expect(end.find((n) => n.text === "列 1")?.visibility).toMatchObject({
    kind: "offscreen",
    direction: "left",
  });
  expect(end.find((n) => n.label === "横向内容")?.actions).toContain("scroll");
});

it("native capabilities keep transparent listeners and disabled controls as touch blockers", async () => {
  const { named, yaml } = await nativeCase("overlap/blockers");
  for (const [target, blocker] of [
    ["触摸监听器下方", "透明监听器"],
    ["禁用遮罩下方", "禁用遮罩"],
  ] as const) {
    const lower = named(target);
    const overlay = named(blocker);
    expect(lower.visibility).toMatchObject({ kind: "blocked", byId: overlay.id });
    expect(yaml).toContain(`blocked? by @${overlay.id}`);
    expect(overlay.actions).toEqual([]);
    tapNode(lower);
  }
  expect(named("透明监听器").visibility?.kind).toBe("hidden");
  expect(named("禁用遮罩").state.enabled).toBe(false);
  expect(flatten(fullSnapshot().tree).some((node) => node.text === "已触发")).toBe(false);
});

it("prints unchecked after toggling a Compose checkbox", async () => {
  await launch(["--es", "scene", "state/controls"], ".debug.CaseScenarioActivity");
  const initial = mobileuseJson("tree", "--full", "--format", "json").body.data;
  const checkbox = requireNode(
    flatten(initial.tree).find((node) => node.testId === "state-controls-checked"),
    "state-controls-checked",
  );
  expect(checkbox.state.checked).toBe(true);
  tapNode(checkbox);
  await sleep(250);

  const unchecked = mobileuseJson("tree", "--full", "--format", "json").body.data;
  const uncheckedNode = requireNode(
    flatten(unchecked.tree).find((node) => node.testId === "state-controls-checked"),
    "state-controls-checked",
  );
  expect(uncheckedNode.state.checked).toBe(false);
  expect(tree("--full")).toContain("unchecked");

  tapNode(uncheckedNode);
  await sleep(250);
  const checked = mobileuseJson("tree", "--full", "--format", "json").body.data;
  expect(
    flatten(checked.tree).find((node) => node.testId === "state-controls-checked")?.state.checked,
  ).toBe(true);
  expect(tree("--full")).toContain("checked");
});
