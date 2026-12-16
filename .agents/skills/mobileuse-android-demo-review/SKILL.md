---

name: mobileuse-android-demo-review
description: 在 MobileUse 仓库生成或刷新 Android View、Compose 和 Flutter 示例的离线 HTML 验收报告。用于对照设备截图、紧凑文本、压缩 YAML 和完整 JSON，按节点编号定位控件，检查混排、弹窗、遮挡及引擎重建。
---

# MobileUse UI 快照验收

在仓库根目录运行。连接一台 Android 设备或模拟器，多设备时指定序列号。

## Android View 与 Compose

```sh
node .agents/skills/mobileuse-android-demo-review/scripts/generate_report.mjs
```

默认构建 CLI 和 Debug APK，按 `DemoCases.kt` 的场景、分组和预期采集，验证 A30 原生 Dialog 与 A31 Compose Popup、Dialog 的交互。结束后释放设备锁并返回目录。产物为 `e2e/mobileuse-android-demo-review.html`。

局部复查用 `--cases A30,A31`，默认写入 `e2e/build/mobileuse-android-demo-review.html`，保留全量报告。可用 `--output` 指定路径。可传 `--device emulator-5554`。仅在 CLI 和 APK 已是当前版本时使用 `--skip-build`。

## Flutter

按 [Flutter 设备验收](../../../sdk/flutter/README.md#设备验收) 准备两个 Debug APK 和 ImageMagick，运行 `node e2e/flutter/review.mjs`。多设备时设置 `MUSE_E2E_DEVICE`。用例通过后写入 `e2e/mobileuse-flutter-demo-review.html`。

## 核对与交付

两端共用 `e2e/review.mjs` 和 `e2e/review.template.html`。每个状态只采一次 `muse tree --format yaml`，从该次 `snapshotPath` 读取完整 JSON，关联同一画面的截图。报告从同一份完整 JSON 调用 `mused` 的格式化逻辑生成紧凑文本和压缩 YAML，将临时路径替换为可下载的文件名。

打开报告，核对默认紧凑文本、YAML 与完整 JSON 切换、状态切换、点击 `@编号` 高亮、隐藏或折叠节点检索和 TXT、YAML、JSON 文件下载。交付 HTML 链接，说明覆盖范围和异常。区分采集完成与断言通过。
