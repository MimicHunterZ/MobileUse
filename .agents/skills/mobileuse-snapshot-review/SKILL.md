---
name: mobileuse-snapshot-review
description: 生成、刷新或核对 MobileUse 的 Android View、Compose、原生 iOS 和 Flutter 双端示例 HTML 快照报告。修改 tree 默认输出、节点引用、下载格式或报告模板时也用它检查已有报告。
---

# MobileUse UI 快照验收

从仓库根目录执行[设备验收](../../../e2e/README.md)。选择空闲设备，生成报告会安装并启动对应示例。只查现有记录时打开指定的 `artifacts/<run>/review.html`。

## 采集与重建

```sh
pnpm review android --device "$SERIAL"
pnpm review android --device "$SERIAL" --case windows/compose-modal
pnpm review ios --device "$UDID"
pnpm review flutter --platform android --device "$SERIAL"
pnpm review flutter --platform ios --device "$UDID"
pnpm review --from "artifacts/$RUN/review.html"
```

变更 SDK、操作或场景后，在目标设备重新采集。生成器使用该次快照的完整 JSON 与截图，核对压缩 YAML，生成对应的紧凑文本。iOS 原生报告使用真实 muse 输入和控件回调，Flutter 报告只需对应平台的 Flutter 示例。局部报告保存在独立运行目录。

只修改模板或输出格式时使用 `--from`，逐项对照重建前后的场景、状态、完整 JSON、原图和交互记录。检查失败时保留旧报告和错误。结果只放在 `artifacts/`，不提交 HTML。

## 核对与交付

1. 先看各状态的断言和节点引用。报告保留原图；人工看图先看对应状态的缩略图，文字不清、遮挡或像素偏差再看原图局部。像素断言始终用原图。
2. 打开报告，核对默认紧凑文本、YAML 与完整 JSON 切换、状态切换、点击 `@编号` 高亮、隐藏或折叠节点检索和 TXT、YAML、JSON 文件下载。
3. 交付 HTML 链接，列出覆盖范围、异常和没验证的部分。明确是离线重生成还是本次设备实测；采集完成不等于断言通过，旧报告的通过标记不代表当前 SDK 已通过。
