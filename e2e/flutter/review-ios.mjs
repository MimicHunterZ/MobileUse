import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeReview } from "../review.mjs";

const dir = import.meta.dirname;

function verifyIosPixels(name, raw, pngBase64) {
  const { width, height } = raw.screen;
  const data = execFileSync("magick", ["png:-", "-depth", "8", "rgb:-"], {
    input: Buffer.from(pngBase64, "base64"),
    maxBuffer: width * height * 4,
  });
  assert.equal(data.length, width * height * 3);
  const flatten = (nodes) => nodes.flatMap((n) => [n, ...flatten(n.children ?? [])]);
  const all = flatten(raw.tree);
  assert.equal(
    all.filter((n) => n.text?.startsWith("iOS UILabel #0")).length,
    name === "dual" ? 2 : 1,
  );
  const views = all.filter((n) => n.simpleName === "FlutterView");
  assert.equal(views.length, name === "dual" ? 2 : 1);
  const result = [];
  for (const [index, host] of views.entries()) {
    const nodes = flatten([host]);
    const mount = nodes.find((n) => n.ext?.platformViewId === 0);
    const native = mount.children.find((n) => n.origin === "uikit");
    const tag = index === 0 ? "dual-A" : "dual-B";
    const suffix = name === "dual" ? ` ${tag}` : "";
    assert.equal(native.text, `iOS UILabel #0${suffix}`);
    if (name === "dual") assert(nodes.some((n) => n.text === `Snapshot / ${tag}`));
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
            Math.abs(data[i] - color[0]) > 2 ||
            Math.abs(data[i + 1] - color[1]) > 2 ||
            Math.abs(data[i + 2] - color[2]) > 2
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
    if (name === "dual") {
      check(
        nodes.find((n) => n.testId === "marker"),
        index === 0 ? [232, 19, 88] : [0, 115, 203],
      );
    }
  }
  return result;
}

const reportArg = process.argv[2];
let reportPath = reportArg;
if (!reportPath) {
  const simulator = process.env.MUSE_IOS_SIMULATOR;
  assert(simulator, "Set MUSE_IOS_SIMULATOR or pass an existing report JSON path");
  reportPath = join(dir, `build/review-ios-${simulator}.json`);
  execFileSync("python3", ["-B", join(dir, "ios.py")], {
    cwd: join(dir, "../.."),
    env: { ...process.env, MUSE_FLUTTER_IOS_REPORT: reportPath },
    stdio: "inherit",
  });
}

const { device, os, osVersion, environment, samples } = JSON.parse(
  readFileSync(reportPath, "utf8"),
);
for (const key of ["hybrid", "dual"]) {
  samples[key].measurements = verifyIosPixels(key, samples[key].full, samples[key].png);
}

function scene(group, id, title, expected, after, beforeName, afterName) {
  const states = [{ key: id, label: beforeName, ...samples[id] }];
  if (after) states.push({ key: after, label: afterName, ...samples[after] });
  return { group, id, title, expected, states };
}

const cases = [
  scene(
    "节点与内容",
    "groups",
    "商品卡片与动作",
    "两张 ProductCard 分别保留加入购物车、详情和收藏。可在完整树中搜索 YAML 折叠的 InkWell。",
  ),
  {
    group: "节点与内容",
    id: "form",
    title: "表单与焦点",
    expected:
      "邮箱与姓名始终标记 setText。焦点从邮箱切换到姓名时，focused 随之移动。只读和停用输入框无 setText。",
    states: [
      { key: "form", label: "未聚焦", ...samples.form },
      { key: "focused", label: "聚焦邮箱", ...samples.focused },
      { key: "explicit", label: "聚焦姓名", ...samples.explicit },
    ],
  },
  scene(
    "节点与内容",
    "capabilities",
    "标准控件与自定义语义",
    "对照 Material、Cupertino、自绘控件和自定义开关。合并的勾选框只有一个点击动作，详情区与收藏按钮可独立定位。",
  ),
  scene(
    "节点与内容",
    "axes",
    "横纵滚动与边界",
    "横向列表和纵向网格在首尾都保留 scroll。短内容和空列表在完整 JSON 中保留 scrollable，未提供滚动动作。",
    "ends",
    "起点",
    "末尾",
  ),
  scene(
    "遮挡与弹层",
    "touch",
    "无动作的触摸拦截",
    "前三个按钮分别被透明的 AbsorbPointer、禁用按钮和 Listener 遮挡。AbsorbPointer 自身不加入命中路径，遮挡者标为推断。指针分发仅 IgnorePointer 允许命中底层。",
    "tapped",
    "点击前",
    "依次点击后",
  ),
  scene(
    "节点与内容",
    "list",
    "长列表与视口",
    "ListView 提供 scroll，列表项各自保留 click。已构建的视口外项在 YAML 中按方向汇总。查找 Item 0 可见屏外标记，Item 499 尚未构建。",
  ),
  scene(
    "遮挡与弹层",
    "stack",
    "透明遮挡",
    "底层按钮可见，但点击由透明 FilledButton 接收。点击 blocked by 后的编号可以查看隐藏节点。",
  ),
  scene(
    "遮挡与弹层",
    "dialog",
    "模态弹窗",
    "底层五个编辑按钮和悬浮按钮被遮挡。弹窗中的取消和保存保持可用。",
  ),
  scene(
    "遮挡与弹层",
    "sheet",
    "底部面板",
    "ModalBarrier 阻挡底层五个编辑按钮，面板中的应用筛选按钮可用。",
  ),
  scene(
    "遮挡与弹层",
    "overlay",
    "局部浮层",
    "浮层只遮挡命中区域内的按钮。对照各编辑按钮的 blocked 状态。",
  ),
  scene(
    "跨框架与引擎",
    "hybrid",
    "原生与 Flutter 混排",
    "顶部是 UIKit 宿主，Flutter 页内再嵌入原生 UiKitView（UILabel）。对照快照边界与截图上的黄色区域（允许误差 2 px）。",
  ),
  scene(
    "跨框架与引擎",
    "native-clip",
    "滚动视口裁剪原生控件",
    "第一组完整可见，第二组只有上行可见，第三组滑出视口后脱离窗口层级（window == nil）。搜索第二组下行和第三组两行，检查 offscreen(below) 标记与外框映射。",
  ),
  scene(
    "跨框架与引擎",
    "native-overlay",
    "原生浮层遮挡 Flutter",
    "UIKit 兄弟遮罩覆盖 FlutterView，经 windowHitTest 检出提交按钮为 full occlusion 且 blocked by 原生遮罩。",
  ),
  scene(
    "跨框架与引擎",
    "dual",
    "双引擎坐标",
    "两个引擎的 PlatformView ID 同为 0。检查各自的原生文本和缩放色块，允许误差为 2 px。",
  ),
  scene(
    "跨框架与引擎",
    "rebuild",
    "引擎重建",
    "保留引擎 A，销毁 B。新引擎 C 延迟 11 秒创建自定义 Binding 与 Zone，期间返回 NOT_FOUND，首帧就绪后恢复采集且进程未重启。",
    "rebuilt",
    "重建前",
    "重建后",
  ),
  scene(
    "快照生命周期",
    "transition",
    "切页与引用",
    "切页后仍可展开旧快照。重新采集新页面后，原引用返回 STALE_REF，原 JSON 内容保持不变。",
    "navigated",
    "切页前",
    "切页后",
  ),
  scene(
    "快照生命周期",
    "timeout-2s",
    "超时恢复 · 2 s",
    "CLI 预算为 2 秒。示例暂停 3 秒，触发采集超时。旧引用失效且迟到响应不会恢复旧引用，重新采集后可搜索暂停按钮。",
    "recovered-2s",
    "暂停前",
    "恢复后",
  ),
  scene(
    "快照生命周期",
    "timeout-700ms",
    "超时恢复 · 700 ms",
    "CLI 预算为 700 毫秒。请求提前超时，迟到的响应不会恢复旧引用。重新采集后可搜索暂停按钮。",
    "recovered-700ms",
    "暂停前",
    "恢复后",
  ),
];

const output = join(dir, `../mobileuse-flutter-ios-${osVersion}-review.html`);
writeReview(output, {
  title: `Flutter UI 快照验收（${os}）`,
  device,
  os,
  environment,
  cases,
  verified: true,
});
