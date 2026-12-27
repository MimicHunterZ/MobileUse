import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { afterAll, expect, it } from "vitest";
import { parse } from "yaml";
import { type ReviewSample, writeReview } from "../review.ts";
import { runEnv } from "../shared/run.ts";
import { loadScenarios } from "../shared/scenarios.ts";
import {
  adb,
  device,
  flatten,
  openScene,
  requireNode,
  setupDemo,
  sleep,
  tapNode,
  tree,
} from "./demo.ts";

setupDemo();

const markers: Record<string, string[]> = JSON.parse(
  readFileSync(
    new URL("../../demos/android/src/androidTest/assets/catalog.json", import.meta.url),
    "utf8",
  ),
);
const catalog = loadScenarios("android", "android").filter((item) => item.report);
expect(catalog.map((item) => item.id).sort()).toEqual(Object.keys(markers).sort());
const selected = runEnv.MOBILEUSE_E2E_CASE;
const cases = catalog.filter((item) => !selected || item.id === selected);
if (!cases.length) throw new Error(`Unknown Android scene: ${selected}`);
const output = runEnv.MOBILEUSE_E2E_REVIEW;
const captured: { id: string; states: (ReviewSample & { label: string; expected: string })[] }[] =
  [];
it.each(cases)("$id", async (item) => {
  const { id } = item;
  await openScene(id);
  const states: (ReviewSample & { label: string; expected: string })[] = [];
  function capture(label: string, expected = item.description) {
    const yaml = tree();
    const { snapshotPath, snapshotId } = parse(yaml);
    const full = JSON.parse(readFileSync(snapshotPath, "utf8"));
    expect(full.snapshotId).toBe(snapshotId);
    const nodes = flatten(full.tree);
    const page = full.pages.find(
      (entry: { simpleName: string }) => entry.simpleName === "CaseScenarioActivity",
    );
    expect(page).toBeDefined();
    expect(nodes.some((n) => n.text?.includes(id))).toBe(true);
    if (item.toolkit === "compose") expect(nodes.some((n) => n.origin === "compose")).toBe(true);
    if (output) {
      const png = execFileSync("adb", ["-s", device, "exec-out", "screencap", "-p"], {
        maxBuffer: Infinity,
      }).toString("base64");
      states.push({
        key: states.length ? `${id}-${states.length}` : id,
        label,
        expected,
        full,
        yaml,
        png,
      });
    }
    return {
      nodes,
      root: requireNode(
        nodes.find((n) => n.id === page.rootId),
        id,
      ),
    };
  }
  let state = capture("初始页面");
  const fields = state.nodes.flatMap((n) => [n.testId, n.label, n.text]);
  expect(fields).toEqual(expect.arrayContaining(markers[id] ?? []));
  const tap = async (text: string, delay: number) => {
    tapNode(
      requireNode(
        state.nodes.find((n) => n.text === text),
        text,
      ),
    );
    await sleep(delay);
  };
  const check = (text: string, visible: boolean, count: number, blocked: boolean) => {
    const texts = state.nodes.map((n) => n.text);
    expect(texts.includes(text)).toBe(visible);
    expect(texts).toContain(`底层点击次数：${count}`);
    expect(state.root.visibility?.kind === "blocked").toBe(blocked);
  };
  const compose = id === "windows/compose-modal";
  if (compose) {
    await tap("打开 Compose Popup", 500);
    state = capture("打开 Popup", "菜单可见，底层 Activity 被遮挡。");
    check("Popup 菜单项", true, 0, true);
    await tap("Popup 菜单项", 500);
    state = capture("选择菜单项", "菜单关闭，底层点击次数仍为 0。");
    check("Popup 菜单项", false, 0, false);
  }
  if (compose || id === "windows/native-dialog") {
    const dialog = compose ? "Compose Dialog" : "原生 Dialog";
    await tap(compose ? "打开 Compose Dialog" : "打开原生 Dialog", 1200);
    state = capture("打开 Dialog", `${dialog} 已显示，底层 Activity 被遮挡。`);
    check(dialog, true, 0, true);
    await tap("点击底层按钮", 500);
    state = capture("点击底层", "弹窗保持显示，底层点击次数仍为 0。");
    check(dialog, true, 0, true);
    await tap("关闭弹窗", 700);
    state = capture("关闭弹窗", "底层 Activity 恢复响应。");
    check(dialog, false, 0, false);
    await tap("点击底层按钮", 350);
    state = capture("关闭后再点击", "底层点击次数更新为 1。");
    check(dialog, false, 1, false);
  }
  if (output) captured.push({ ...item, states });
});
afterAll(async () => {
  if (output && captured.length === cases.length)
    await writeReview(output, {
      title: "Android UI 快照验收",
      device,
      api: adb(device, "shell", "getprop", "ro.build.version.sdk").trim(),
      cases: captured,
    });
});
