# MobileUse

MobileUse 让 AI Agent 通过 `muse` 查询运行中 App 的 UI 快照，并在 Android 上[按 View、Compose 节点引用或屏幕坐标点击](docs/commands/tap.md)。当前支持 Android Debug 的 View、Compose 和 Flutter 混排。iOS 模拟器支持[屏幕坐标点击](docs/commands/tap.md)，也支持采集 Debug 应用的 UIKit、SwiftUI、Flutter 及混排页面快照。

- [系统架构](docs/architecture.md) · [UI 快照](docs/architecture/ui-snapshot.md) · [Flutter 采集](docs/architecture/flutter.md)
- [CLI](docs/cli.md) · [tree 命令](docs/commands/tree.md) · [iOS 接入与验收](sdk/ios/README.md) · [Flutter 接入与验收](sdk/flutter/README.md)
- [UI 操作设计](docs/architecture/ui-input.md) · [快照定位与统一选点决策](docs/adr/0013-snapshot-target-resolution.md) · [操作调研](docs/research/ui-input.md) · [Flutter 调研](docs/research/flutter.md) · [GitHub Issues](https://github.com/MimicHunterZ/MobileUse/issues)
