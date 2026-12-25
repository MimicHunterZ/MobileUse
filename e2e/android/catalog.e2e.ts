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

const markers: Record<string, string[]> = {
  "structure/native": ["input_user", "记住登录"],
  "structure/compose": ["compose-title", "compose-switch"],
  "interop/compose-host": ["Compose 子按钮"],
  "interop/native-text": ["AndroidView 内嵌原生文本"],
  "interop/native-button": ["原生按钮"],
  "interop/round-trip": ["View → Compose", "Compose → View"],
  "interop/nested-hosts": ["内层 Compose"],
  "interop/compose-hosts": ["挂载点 1", "挂载点 2"],
  "interop/native-hosts": ["原生 0", "原生 1", "原生 2"],
  "interop/siblings": ["同级原生节点", "同级 Compose 节点"],
  "overlap/native-cover": ["原生遮挡层", "被原生层覆盖的 Compose 按钮"],
  "overlap/compose-cover": ["Compose 覆盖层", "被遮挡的原生按钮"],
  "interop/deep": ["深层混合节点"],
  "state/conditional": ["切换节点"],
  "state/counter": ["当前值：0", "递增"],
  "state/controls": ["state-controls-checked", "state-controls-enabled"],
  "semantics/native-state": ["禁用按钮", "已选中"],
  "semantics/text-fields": ["正文与描述不同", "独立描述"],
  "semantics/ids": ["save_profile", "back_btn"],
  "semantics/virtual-chart": ["一季度", "二季度"],
  "semantics/merged": ["子文本甲", "合并子文本"],
  "scroll/native": ["原生列表项 30"],
  "scroll/lazy": ["Compose 懒加载项 1"],
  "scroll/mixed": ["滚动中的原生节点", "列表末尾原生节点"],
  "geometry/clipping": ["部分裁剪的原生文本"],
  "geometry/offscreen": ["向下离屏节点"],
  "geometry/visibility": ["正常可见节点"],
  "geometry/transforms": ["旋转缩放", "原生变换参考"],
  "overlap/siblings": ["底层按钮", "上层文字"],
  "windows/native-dialog": ["打开原生 Dialog"],
  "windows/compose-modal": ["打开 Compose Popup", "打开 Compose Dialog"],
  "windows/keyboard": ["windows-keyboard-focused-input"],
  "lifecycle/recreation": ["重建 Activity"],
  "lifecycle/navigation": ["打开第二个 Activity"],
  "semantics/image-button": ["back_btn", "返回"],
  "semantics/duplicate-label": ["帮助"],
  "semantics/clickable-parent": ["登录"],
  "semantics/special-text": ['价格: "¥99" #promo\n限时特惠 🚀'],
  "structure/deep-layout": ["深层确认"],
  "extensions/adapter": ["会员专属", "tag_vip"],
  "extensions/provider": ["立即体验", "canvas_cta"],
  "semantics/progress": ["音量"],
  "semantics/editability": ["备用通知"],
  "extensions/deep-tree": ["末级目录"],
  "scroll/boundaries": ["横向内容"],
  "overlap/blockers": ["透明监听器", "禁用遮罩"],
};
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
