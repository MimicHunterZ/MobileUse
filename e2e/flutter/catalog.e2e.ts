import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import { checkJson } from "@mimichunterz/mobileuse-snapshot-test";
import { afterAll, beforeAll, expect } from "vitest";
import { type ReviewSample, writeReview } from "../review.ts";
import { runEnv } from "../shared/run.ts";
import { projectDir } from "./build.ts";
import {
  api,
  app,
  catalog,
  checkDiff,
  device,
  flatten,
  ios,
  linkage,
  mobileuse,
  oneNode,
  open,
  output,
  pm,
  read,
  refresh,
  requireNode,
  runScenes,
  type Scenario,
  target,
  testScene,
} from "./fixture.ts";
import { verifyPixels } from "./pixels.ts";

import { verifyRpc } from "./rpc.ts";

const report = runEnv.MOBILEUSE_E2E_REVIEW;
const platform = ios ? "ios" : "android";
type Sample = ReviewSample & { label?: string; evidence?: unknown; measurements?: unknown };
const samples = new Map<string, Sample[]>();
async function snapshot(
  entry: Scenario,
  key: string,
  label: string | undefined,
  evidence?: unknown,
  result?: Awaited<ReturnType<typeof refresh>>,
) {
  const view = result ?? (await refresh(key === "rebuilt" ? 2 : 0));
  const { yaml, full } = view;
  const measure = ["hybrid", "dual", "rebuilt"].includes(key);
  if (report || measure) {
    const image = `${runEnv.MOBILEUSE_E2E_RUN_DIR ?? mobileuse.home}/${key}.png`;
    if (ios) output("xcrun", "simctl", "io", device, "screenshot", image);
    else
      writeFileSync(
        image,
        execFileSync("adb", ["-s", device, "exec-out", "screencap", "-p"], { maxBuffer: Infinity }),
      );
    const measurements = measure ? verifyPixels(key, full, image, platform) : undefined;
    if (report) {
      const states = samples.get(entry.id) ?? [];
      states.push({
        key,
        ...(label !== undefined && { label }),
        yaml,
        full,
        png: readFileSync(image, "base64"),
        evidence,
        measurements,
      });
      samples.set(entry.id, states);
    }
  }
  return view;
}
async function capture(entry: Scenario, label?: string) {
  const scene = entry.id;
  let view = await open(entry);
  if (scene === "sheet" || scene === "dialog") {
    const action = scene === "sheet" ? "应用筛选" : "保存";
    const ready = () =>
      view
        .byClass("FilledButton")
        .some((button) => !button.visibility && flatten([button]).some((n) => n.text === action));
    if (!ready())
      await expect
        .poll(
          async () => {
            view = await refresh();
            return ready();
          },
          { timeout: 5000 },
        )
        .toBe(true);
  }
  return snapshot(entry, entry.id, label, undefined, view);
}
let current: { model: string; osVersion: string };
beforeAll(() => {
  if (ios && report)
    current = mobileuse("devices").devices.find((d: { id: string }) => d.id === device);
});
afterAll(async () => {
  mobileuse?.close();
  if (!report || scenes.selected.length !== scenes.passed) return;
  const cases = scenes.selected.map(({ id, title, group, description }) => {
    const states = samples.get(id);
    if (!states?.length) throw new Error(`Missing Flutter review sample for ${id}`);
    return { id, title, group, expected: description, states };
  });
  const title = "Flutter UI 快照验收";
  if (!ios) return writeReview(report, { title, device, api: api(), cases, verified: true });
  const environment = {
    device: current,
    xcode: output("xcodebuild", "-version").split("\n")[0],
    minOS: "15.0",
    system: output("sw_vers", "-productVersion"),
    pm,
    linkage: pm === "cocoapods" ? linkage : undefined,
  };
  const os = `iOS ${current.osVersion}`;
  await writeReview(report, {
    title: `${title}（${os}）`,
    device: current.model,
    os,
    environment,
    cases,
    verified: true,
  });
});

function center(node: RawNode) {
  const { x, y, width, height } = node.bounds;
  return `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`;
}
function tapNode(node: RawNode) {
  return mobileuse("tap", center(node), ...target);
}
const demoLines = readFileSync(
  new URL("../../demos/flutter/main.dart", import.meta.url),
  "utf8",
).split("\n");

// Verify the installed host uses the selected packages, including renamed path dependencies.
function checkUiLibrary(file: string, name: string) {
  const { MOBILEUSE_FLUTTER_UI_PACKAGES } = process.env;
  if (MOBILEUSE_FLUTTER_UI_PACKAGES !== "1") return;
  const config = join(projectDir(), ".dart_tool/package_config.json");
  const { packages }: { packages: { name: string; rootUri: string }[] } = JSON.parse(
    readFileSync(config, "utf8"),
  );
  const pkg = packages.find((p) => p.name === name);
  if (!pkg) throw new Error(`Missing Flutter package ${name}`);
  const root = new URL(pkg.rootUri, pathToFileURL(config)).href.replace(/\/$/, "");
  expect(file.startsWith(`${root}/`), file).toBe(true);
}

function callSite(call: string, snippet: string) {
  const lines = demoLines.filter((line) => line.includes(snippet));
  const [line] = lines;
  if (!line || lines.length !== 1) throw new Error(`Expected one Dart call for ${snippet}`);
  return expect.objectContaining({
    file: expect.stringMatching(/\/main\.dart$/),
    line: demoLines.indexOf(line) + 1,
    column: line.indexOf(`${call}(`) + 1,
    call,
    local: true,
  });
}

testScene("groups", async (entry) => {
  const { yaml, byClass, nodes, expand, snapshotId, snapshotPath } = await capture(entry);
  expect(yaml.match(/ProductCard @/g)).toHaveLength(2);
  expect(yaml).toMatch(/\+\d+ folded/);
  expect(byClass("ProductCard")).toHaveLength(2);
  for (const [i, card] of byClass("ProductCard").entries()) {
    const ink = requireNode(
      flatten([card]).find((n) => n.simpleName === "InkWell"),
      "button InkWell",
    );
    const result = mobileuse("locate", `@${ink.id}`, ...target);
    expect(result).toEqual({
      ref: `@${ink.id}`,
      location: expect.objectContaining({ kind: "flutter", resolution: "snapshot" }),
    });
    checkUiLibrary(result.location.calls[0].file, "material_ui");
    expect(result.location.calls.slice(0, 4)).toEqual([
      expect.objectContaining({ call: "InkWell", depth: 0, local: false }),
      callSite(
        "ElevatedButton",
        "ElevatedButton(onPressed: () {}, child: const Text('加入购物车')",
      ),
      callSite("Column", "Widget build(BuildContext context) => Column("),
      callSite("ProductCard", i === 0 ? "ProductCard('键盘')" : "ProductCard('鼠标')"),
    ]);
    const label = oneNode(
      flatten([card]).filter((n) => n.text === "加入购物车"),
      "cart label",
    );
    expect(mobileuse("locate", `@${label.id}`, ...target).location.calls[0]).toEqual(
      callSite("Text", "Text('加入购物车')"),
    );
    const entries = flatten([card]);
    expect(entries.flatMap((n) => (n.text ? [n.text] : []))).toEqual([
      i === 0 ? "键盘" : "鼠标",
      "¥299",
      "加入购物车",
      "详情",
      "收藏",
    ]);
    expect(entries.filter((n) => n.actions.includes("click")).map((n) => n.simpleName)).toEqual([
      "ElevatedButton",
      "GestureDetector",
      "TextButton",
    ]);
  }
  expect(
    oneNode(
      nodes.filter((n) => n.text === "保留隐藏内容"),
      "hidden content",
    ).visibility?.kind,
  ).toBe("hidden");
  expect(yaml).not.toContain("InkWell");
  const ink = requireNode(byClass("InkWell")[0], "InkWell");
  const found = mobileuse("find", "--class", "InkWell", "--app", app);
  expect(found.snapshotId).not.toBe(snapshotId);
  expect(found.snapshotPath).not.toBe(snapshotPath);
  expect(found.matches[0].ref).toBe(`@${ink.id}`);
  expect(expand(ink.id).simpleName).toBe("InkWell");
  expect(mobileuse("locate", found.matches[0].ref, ...target)).toMatchObject({
    ref: found.matches[0].ref,
    location: { kind: "flutter", resolution: "snapshot" },
  });
  expect(readFileSync(snapshotPath, "utf8")).not.toMatch(
    /main\.dart|creationLocation|fileIndex|byNode/,
  );
});

testScene("form", async (entry) => {
  const initial = await capture(entry, "未聚焦");
  const { yaml, byClass } = initial;
  const checkFields = (view: { yaml: string; full: { tree: RawNode[] } }, focused?: string) => {
    const fields = flatten(view.full.tree).filter((n) => n.simpleName === "TextField");
    expect(fields.map((n) => n.hint)).toEqual(["邮箱", "姓名", "密码", "只读", "停用"]);
    expect(view.yaml).not.toContain("hidden-password-42");
    expect(JSON.stringify(view.full)).not.toContain("hidden-password-42");
    for (const field of fields) {
      const editable = field.hint === "邮箱" || field.hint === "姓名" || field.hint === "密码";
      const disabled = field.hint === "停用";
      const line = view.yaml.split("\n").find((l) => l.includes(`TextField @${field.id} `));
      if (field.hint === "邮箱") {
        expect(field.value).toBe("contact@example.test");
        expect(line).toContain('text="contact@example.test"');
      } else if (field.hint === "密码") {
        expect(field).not.toHaveProperty("value");
        expect(line).not.toMatch(/(text|value)=/);
      }
      expect(field.state.enabled).toBe(!disabled);
      expect(field.state.focused).toBe(field.hint === focused);
      expect(field.actions.includes("setText")).toBe(editable);
      expect(line).toContain(`hint="${field.hint}"`);
      expect(line?.includes("disabled")).toBe(disabled);
      expect(line?.includes("focused")).toBe(field.hint === focused);
      expect(line?.includes("setText")).toBe(editable);
      expect(flatten([field]).flatMap((n) => n.actions)).toEqual([...new Set(field.actions)]);
    }
    return fields;
  };
  const fields = checkFields(initial);
  expect(initial.full).not.toHaveProperty("truncated");
  expect(initial.nodes.filter((n) => n.origin === "flutter").length).toBeGreaterThan(30);
  const submit = oneNode(
    initial.nodes.filter((n) => n.origin === "flutter" && n.text === "提交"),
    "submit",
  );
  expect(mobileuse("find", "提交", "--exact", ...target).matches).toMatchObject([
    { ref: `@${submit.id}` },
  ]);
  initial.current(submit);
  expect(yaml).toMatch(/OutlinedButton @\d+ \[disabled[^\n]*\n +.*Text @.*"禁用"/);
  const disabled = byClass("OutlinedButton")[0];
  expect(disabled?.actions).toEqual([]);
  expect(disabled?.text).toBeUndefined();
  expect(yaml).toContain('hint="邮箱"');
  expect(yaml).toMatch(/Switch @\d+ \[checked/);
  const icon = requireNode(byClass("IconButton")[0], "selected button");
  expect(yaml).toContain(`IconButton @${icon.id} [selected, click`);
  expect(
    flatten([icon])
      .filter((n) => n.actions.includes("click"))
      .map((n) => n.id),
  ).toEqual([icon.id]);
  expect(icon.children?.length).toBeGreaterThan(0);
  const focused = tapNode(requireNode(fields[0], "default focus"));
  checkDiff(focused);
  expect(focused.ui.baseSnapshotId).toBe(initial.snapshotId);
  await sleep(750);
  const next = checkFields(await snapshot(entry, "focused", "聚焦邮箱"), "邮箱");
  tapNode(requireNode(next[1], "explicit focus"));
  await sleep(500);
  checkFields(await snapshot(entry, "explicit", "聚焦姓名"), "姓名");
});

testScene("capabilities", async (entry) => {
  const { byClass, yaml, nodes } = await capture(entry);
  const rows = yaml.split("\n");
  function checkOwner(
    node: RawNode,
    actions: RawNode["actions"],
    checked?: boolean,
    enabled = true,
  ) {
    const ref = `${node.simpleName} @${node.id}`;
    expect(node.actions, ref).toEqual(actions);
    expect(node.state.checked, ref).toBe(checked);
    expect(node.state.enabled, ref).toBe(enabled);
    expect(
      flatten([node]).flatMap((child) => child.actions),
      ref,
    ).toEqual(actions);

    const row = rows.find((line) => line.includes(`${ref} `));
    const flags: string[] = [...actions];
    if (checked !== undefined) flags.push(checked ? "checked" : "unchecked");
    if (!enabled) flags.push("disabled");
    expect(
      row?.match(/\b(?:click|longClick|setText|checked|unchecked|disabled)\b/g)?.sort(),
      ref,
    ).toEqual(flags.sort());
    return row;
  }
  for (const name of ["FilledButton", "CupertinoButton"]) {
    checkOwner(oneNode(byClass(name), name), ["click"]);
  }
  const painted = oneNode(byClass("PaintedAction"), "painted control");
  const button = oneNode(
    flatten([painted]).filter((n) => n.simpleName === "Semantics" && n.label === "自绘"),
    "painted button semantics",
  );
  expect(painted.actions).toEqual([]);
  expect(checkOwner(button, ["click", "longClick"])).toContain("自绘");
  for (const name of ["Switch", "CupertinoSwitch"]) {
    checkOwner(oneNode(byClass(name), name), ["click"], false);
  }
  const toggle = oneNode(
    byClass("Semantics").filter((n) => n.children?.some((child) => child.text === "自定义开关")),
    "custom switch semantics",
  );
  checkOwner(toggle, ["click"], false);
  const editor = requireNode(byClass("CupertinoTextField")[0], "Cupertino editor");
  expect(editor.actions).toContain("setText");
  expect(editor.state.focused).toBe(false);
  checkOwner(editor, editor.actions);
  const inner = oneNode(
    flatten([editor]).filter((n) => n.simpleName === "EditableText"),
    "Cupertino EditableText",
  );
  const { calls } = mobileuse("locate", `@${inner.id}`, ...target).location;
  checkUiLibrary(calls[0].file, "cupertino_ui");
  expect(calls.slice(0, 2)).toEqual([
    expect.objectContaining({ call: "EditableText", depth: 0, local: false }),
    callSite("CupertinoTextField", "CupertinoTextField(placeholder: '地址')"),
  ]);
  const checks = byClass("Checkbox");
  checkOwner(requireNode(checks[0], "unchecked checkbox"), ["click"], false);
  checkOwner(requireNode(checks[1], "mixed checkbox"), ["click"]);
  checkOwner(requireNode(checks[2], "disabled checkbox"), [], true, false);
  expect(byClass("Slider")[0]?.value).toMatch(/50/);
  const merged = oneNode(
    byClass("MergeSemantics").filter((n) =>
      flatten([n]).some((child) => child.testId === "merged"),
    ),
    "merged control",
  );
  checkOwner(merged, ["click"], true);
  const excluded = requireNode(
    byClass("ExcludeSemantics").find((n) => flatten([n]).some((c) => c.text === "排除语义")),
    "excluded control",
  );
  expect(flatten([excluded]).flatMap((n) => n.actions)).toEqual([]);
  const card = oneNode(
    nodes.filter((n) => n.testId === "card"),
    "parent action",
  );
  expect(card.actions).toEqual(["click", "longClick"]);
  expect(
    flatten([card])
      .filter((n) => n.actions.includes("click"))
      .map((n) => n.simpleName),
  ).toEqual(["GestureDetector", "TextButton"]);
});

testScene("axes", async (entry) => {
  const initial = await capture(entry, "起点");
  function verify(view: { yaml: string; full: { tree: RawNode[] } }) {
    const nodes = flatten(view.full.tree);
    for (const id of ["horizontal", "vertical", "empty", "short"]) {
      const host = oneNode(
        nodes.filter((n) => n.testId === id),
        id,
      );
      const canScroll = id === "horizontal" || id === "vertical";
      expect(host.state.scrollable, id).toBe(true);
      expect(host.actions, id).toEqual(canScroll ? ["scroll"] : []);
      const line = view.yaml.split("\n").find((l) => l.includes(`@${host.id} `));
      expect(line).toContain(`id="${id}"`);
      expect(line?.includes("scroll")).toBe(canScroll);
    }
    expect(nodes.filter((n) => n.actions.includes("scroll"))).toHaveLength(2);
  }
  verify(initial);
  expect(initial.yaml).toContain("横 0");
  expect(initial.yaml).toContain("格 0");
  tapNode(
    oneNode(
      initial.nodes.filter((n) => n.text === "滚至末尾"),
      "jump",
    ),
  );
  await sleep(450);
  const end = await snapshot(entry, "ends", "末尾");
  verify(end);
  expect(end.yaml).toContain("横 7");
  expect(end.yaml).toContain("格 17");
});

testScene("touch", async (entry) => {
  const { nodes, expand } = await capture(entry, "点击前");
  for (const name of ["AbsorbPointer", "FilledButton", "Listener", "IgnorePointer"]) {
    const target = oneNode(
      nodes.filter(
        (n) =>
          n.simpleName === "FilledButton" && flatten([n]).some((c) => c.text === `底层 ${name}`),
      ),
      name,
    );
    expect(target.actions).toEqual(["click"]);
    tapNode(target);
    if (name === "IgnorePointer") {
      expect(target.visibility).toBeUndefined();
      continue;
    }
    expect(target.visibility).toMatchObject({ kind: "blocked", byName: name });
    if (target.visibility?.kind !== "blocked") throw new Error(name);
    if (ios) expect(target.visibility.inferred).toBe(name === "AbsorbPointer");
    const blocker = expand(target.visibility.byId);
    expect(blocker.simpleName).toBe(name);
    expect(blocker.visibility.kind).toBe("hidden");
    expect(blocker.actions).toEqual([]);
    if (name === "FilledButton") expect(blocker.state.enabled).toBe(false);
  }
  await sleep(350);
  expect((await snapshot(entry, "tapped", "依次点击后")).yaml).toContain('"已触发 IgnorePointer"');
});

testScene("stack", async (entry) => {
  const { yaml, byClass, expand } = await capture(entry);
  const blocker = requireNode(byClass("FilledButton")[0], "transparent button");
  const text = mobileuse.raw("tree", `@${byClass("RootWidget")[0]?.id}`, "--app", app);
  expect(text.code, text.stdout).toBe(0);
  expect(text.stdout).toContain(`blocked by @${blocker.id}`);
  expect(text.stdout).not.toContain("(FilledButton)");
  expect(yaml).toContain(`blocked by @${blocker.id} (FilledButton)`);
  expect(yaml).toMatch(/\+\d+ hidden/);
  expect(yaml).not.toContain("透明拦截");
  expect(expand(blocker.id).visibility.kind).toBe("hidden");
});

testScene("list", async (entry) => {
  const { nodes, yaml, byClass } = await capture(entry);
  const list = requireNode(byClass("ListView")[0], "scroll host");
  expect(list.state.scrollable).toBe(true);
  expect(list.actions).toEqual(["scroll"]);
  expect(yaml).toContain(`ListView @${list.id} [scroll`);
  expect(nodes.find((n) => n.text === "Item 0")?.visibility?.kind).toBe("offscreen");
  expect(nodes.some((n) => n.text === "Item 499")).toBe(false);
  expect(yaml).toMatch(/\+\d+ above/);
  expect(yaml).toMatch(/\+\d+ below/);
});

for (const scene of ["dialog", "sheet", "overlay"])
  testScene(scene, async (entry) => {
    const { byClass, yaml } = await capture(entry);
    expect(byClass("MaterialApp")[0]?.actions).toEqual([]);
    const edits = byClass("ElevatedButton").filter((n) =>
      flatten([n]).some((c) => c.text?.startsWith("编辑 ")),
    );
    expect(edits).toHaveLength(5);
    const blocked = edits.filter((n) => n.visibility?.kind === "blocked");
    if (scene === "overlay") expect(blocked.length).toBeGreaterThan(0);
    else {
      expect(blocked).toHaveLength(5);
      const barriers = byClass("ModalBarrier").map((n) => n.id);
      const action = oneNode(
        byClass("FilledButton").filter((n) =>
          flatten([n]).some((c) => c.text === (scene === "dialog" ? "保存" : "应用筛选")),
        ),
        "modal action",
      );
      expect(action.actions).toContain("click");
      expect(action?.visibility).toBeUndefined();
      if (scene === "dialog") {
        expect(byClass("AlertDialog")).toHaveLength(1);
        expect(byClass("FloatingActionButton")).toHaveLength(1);
        const ids = [...barriers, ...flatten(byClass("AlertDialog")).map((n) => n.id)];
        for (const edit of edits)
          expect(ids).toContain(edit.visibility?.kind === "blocked" && edit.visibility.byId);
        const vis = byClass("FloatingActionButton")[0]?.visibility;
        expect(barriers).toContain(vis?.kind === "blocked" && vis.byId);
      }
      expect(
        blocked.some(
          (n) =>
            n.visibility?.kind === "blocked" &&
            n.visibility.byName === "ModalBarrier" &&
            barriers.includes(n.visibility.byId),
        ),
      ).toBe(true);
    }
    expect(byClass("FilledButton")[0]?.visibility).toBeUndefined();
    if (scene === "dialog") {
      expect(byClass("FloatingActionButton")[0]?.visibility?.kind).toBe("blocked");
      expect(byClass("TextButton")[0]?.visibility).toBeUndefined();
      expect(yaml).toContain("保存修改？");
    } else expect(yaml).toContain(scene === "sheet" ? "应用筛选" : "浮层操作");
  });

testScene("native-clip", async (entry) => {
  const { nodes, yaml, full, snapshotId, snapshotPath, expand } = await capture(entry);
  if (ios) {
    const mounts = nodes.filter((n) => n.flutter?.platformViewId != null);
    expect(mounts).toHaveLength(3);
    const third = oneNode(
      mounts.filter((n) => n.flutter?.platformViewId === 2),
      "third mount",
    );
    const stack = oneNode(
      flatten([third]).filter((n) => n.origin === "uikit" && n.simpleName === "UIStackView"),
      "third stack",
    );
    expect(stack.visibility?.kind).toBe("offscreen");
    expect(mobileuse("locate", `@${stack.id}`, ...target)).toMatchObject({
      ref: `@${stack.id}`,
      location: { kind: "unavailable" },
    });
    for (const value of [stack.bounds.width, stack.bounds.height, stack.bounds.y])
      expect(value).toBeGreaterThan(0);
  }
  const viewport = oneNode(
    nodes.filter((n) => n.testId === "native-viewport"),
    "viewport",
  );
  const edge = viewport.bounds.y + viewport.bounds.height;
  const rows = nodes.filter(
    (n) => n.origin === (ios ? "uikit" : "view") && n.text?.includes("组 · "),
  );
  expect(rows.map((row) => row.text)).toEqual([
    "第一组 · 上",
    "第一组 · 下",
    "第二组 · 上",
    "第二组 · 下",
    "第三组 · 上",
    "第三组 · 下",
  ]);
  expect(
    (ios ? rows.slice(0, 4) : rows).every(
      (row) => row.bounds.height > 0 && row.bounds.y + row.bounds.height <= full.screen.height,
    ),
  ).toBe(true);
  expect(rows.map((row) => row.bounds.y < edge)).toEqual([true, true, true, false, false, false]);
  expect(rows.map((row) => row.visibility?.kind)).toEqual([
    undefined,
    undefined,
    undefined,
    "offscreen",
    "offscreen",
    "offscreen",
  ]);
  for (const row of rows.slice(0, 3)) expect(yaml).toContain(row.text);
  for (const row of rows.slice(3)) {
    expect(yaml).not.toContain(row.text);
    expect(row.visibility).toMatchObject({ direction: "below" });
  }
  const clipped = requireNode(rows[3], "partially clipped group");
  expect(expand(clipped.id)).toMatchObject({
    text: clipped.text,
    visibility: clipped.visibility,
  });
  const found = mobileuse("find", "第二组 · 下", "--app", app);
  expect(found.snapshotId).not.toBe(snapshotId);
  expect(found.snapshotPath).not.toBe(snapshotPath);
  expect(found.matches).toMatchObject([{ ref: `@${clipped.id}`, visibility: "offscreen(below)" }]);
});

for (const scene of ["hybrid", "dual"])
  testScene(scene, async (entry) => {
    const { yaml, tagged, nodes } = await capture(entry);
    if (scene === "hybrid") {
      expect(yaml).toContain(ios ? "iOS / Native host" : "Android / Native host");
      if (ios) {
        const banner = tagged("native-host-banner");
        expect(banner).toMatchObject({ origin: "uikit", text: "iOS / Native host" });
        const host = oneNode(
          nodes.filter((n) => n.flutter?.platformViewId === 0),
          "native host",
        );
        expect(host.origin).toBe("flutter");
        expect(host.flutter).not.toHaveProperty("clipRect");
        const label = oneNode(
          flatten([host]).filter((n) => n.origin === "uikit" && n.text === "iOS UILabel #0"),
          "label",
        );
        expect(label.bounds.y).toBeGreaterThan(banner.bounds.y);
        expect(label.bounds.width).toBeGreaterThan(0);
        expect(label.bounds.height).toBeGreaterThan(0);
      }
    }
  });

testScene("rebuild", async (entry) => {
  const { nodes, snapshotId } = await capture(entry, "重建前");
  const primary = oneNode(
    nodes.filter((n) => n.text === "dual-A"),
    "restart button",
  );

  const secondary = oneNode(
    nodes.filter((n) => n.text === "dual-B"),
    "second engine",
  );
  function locate(node: RawNode, label: string) {
    const result = mobileuse("locate", `@${node.id}`, ...target);
    expect(result).toMatchObject({
      ref: `@${node.id}`,
      location: { kind: "flutter", resolution: "snapshot" },
    });
    expect(result.location.calls[0]).toEqual(callSite("Text", `Text('${label}')`));
    expect(result.location.calls[0].depth).toBe(0);
    return result;
  }
  const first = locate(primary, "dual-A");
  locate(secondary, "dual-B");
  const receipt = tapNode(primary);
  expect(receipt.delivery).toBe("sent");
  await expect.poll(read).toContain("restarted");
  const refresh = () => JSON.parse(mobileuse.raw("tree", "--format", "json", ...target).stdout);
  let pending: unknown;
  await expect
    .poll(() => (pending = refresh().error), { timeout: 5000 })
    .toMatchObject({
      code: "NOT_FOUND",
      message: "Flutter snapshot channel not ready",
    });
  await expect.poll(() => refresh().ok, { timeout: 20000, interval: 500 }).toBe(true);
  const next = await snapshot(entry, "rebuilt", "重建后", pending);
  expect(next.snapshotId).not.toBe(snapshotId);
  expect(locate(primary, "dual-A")).toEqual(first);
  expect(mobileuse.error(3, "locate", `@${secondary.id}`, ...target).code).toBeOneOf([
    "STALE_REF",
    "NOT_HITTABLE",
  ]);
  expect(mobileuse("apps", "-d", device).apps).toContainEqual(
    expect.objectContaining({ appId: app, pid: next.pid }),
  );
  const { full } = next;
  const hosts = flatten(full.tree).filter((n) => n.simpleName === "FlutterView");
  expect(hosts).toHaveLength(2);
  for (const [i, tag] of ["dual-A", "dual-C"].entries()) {
    const subtree = flatten([requireNode(hosts[i], tag)]);
    expect(subtree.some((n) => n.text === `Snapshot / ${tag}`)).toBe(true);
    const button = oneNode(
      subtree.filter((n) => n.text === tag),
      tag,
    );
    if (i === 0) expect(button.id).toBe(primary.id);
    else expect(button.id).not.toBe(secondary.id);
    locate(button, tag);
    const mount = oneNode(
      subtree.filter((n) => n.flutter?.platformViewId === 0),
      tag,
    );
    expect(mount.children?.map((n) => n.text)).toContain(
      (ios ? "iOS UILabel #0 " : "Android TextView #0 ") + tag,
    );
  }
  expect(flatten(full.tree).some((n) => n.text?.includes("dual-B"))).toBe(false);
});

testScene("transition", async (entry) => {
  const { nodes, full, snapshotPath } = await capture(entry, "切页前");
  const old = oneNode(
    nodes.filter((n) => n.text === "旧页面"),
    "old page",
  );
  tapNode(old);
  await sleep(700);
  expect(mobileuse.error(3, "tree", `@${old.id}`, "--app", app).code).toBe("STALE_REF");
  expect(mobileuse.error(3, "locate", `@${old.id}`, ...target).code).toBe("STALE_REF");
  expect((await snapshot(entry, "navigated", "切页后")).yaml).toContain("新页面");
  checkJson(JSON.parse(readFileSync(snapshotPath, "utf8")), full);
  expect(mobileuse.error(3, "tree", `@${old.id}`, "--app", app).code).toBe("STALE_REF");
});

for (const { id } of catalog.filter((scene) => scene.page === "timeout"))
  testScene(id, async (entry) => {
    const budget = entry.id.slice("timeout-".length);
    const { nodes, expand } = await capture(entry, "暂停前");
    const pause = oneNode(
      nodes.filter((n) => n.text === "暂停"),
      "pause button",
    );
    // An app-scoped click would wait for its own post-input capture before the timeout probe.
    expect(mobileuse("tap", center(pause))).not.toHaveProperty("ui");
    await expect.poll(read, { interval: 30 }).toEqual(["paused"]);
    const failed = mobileuse.error(
      7,
      "tree",
      "--app",
      app,
      "--timeout",
      budget,
      "--format",
      "json",
    );
    expect(failed?.code).toBe("TIMEOUT");
    await expect.poll(read, { timeout: 5000 }).toEqual(["paused", "resumed"]);
    expect(expand(pause.id).text).toBe("暂停");
    const next = await snapshot(entry, `recovered-${budget}`, "恢复后", failed);
    await sleep(350);
    const found = mobileuse("find", "暂停", "--app", app);
    expect(found.snapshotId).not.toBe(next.snapshotId);
    expect(found.matches).toMatchObject([{ ref: `@${pause.id}` }]);
  });
testScene("native-overlay", async (entry) => {
  const view = await capture(entry);
  const shield = view.tagged("native-shield");
  const submit = oneNode(
    view.byClass("FilledButton").filter((n) => flatten([n]).some((c) => c.text === "提交")),
    "submit",
  );
  expect(submit.visibility).toMatchObject({ kind: "blocked", byId: shield.id });
  expect(submit.occlusion).toMatchObject({
    coverage: "full",
    blockers: expect.arrayContaining([expect.objectContaining({ byId: shield.id })]),
  });
});
testScene("regression", async (entry) => {
  const { pid } = await capture(entry);
  mobileuse("daemon", "stop");
  await verifyRpc(pid);
});

const scenes = runScenes("catalog");
