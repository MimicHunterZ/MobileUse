# MobileUse

MobileUse 让 AI Agent 通过 `muse` 查询运行中 App 的 UI 快照，在 Android 和 iOS 模拟器上按节点引用或全屏坐标[点击](.agents/skills/mobileuse/references/tap.md)、[双击](.agents/skills/mobileuse/references/doubletap.md)、[长按](.agents/skills/mobileuse/references/longpress.md)、[滑动](.agents/skills/mobileuse/references/swipe.md)和[拖动](.agents/skills/mobileuse/references/drag.md)，也可直接[发送设备按键](.agents/skills/mobileuse/references/key.md)。Android 与 iOS 模拟器上的 Debug 应用还可直接[执行原生代码片段](.agents/skills/mobileuse/references/eval.md)。Debug 快照支持 Android View、Compose、iOS UIKit、SwiftUI 和两端的 Flutter 混排。

[会话引用](docs/adr/0017-session-node-references.md)使用 [RPC 协议 v2](protocol/schema/common.ts#L3)。从 v1 升级时，先用原版 `muse daemon stop` 停止旧守护进程，再同步更新 `muse`、`mused` 和应用内 SDK，重新构建并启动 Debug 应用。可用 `muse --version` 查看工具包的 `data.protocol`。CLI 输出的 `meta.schema` 仍为 `muse.v1`。

- [系统架构](docs/architecture.md) · [UI 快照](docs/architecture/ui-snapshot.md) · [Flutter 采集](docs/architecture/flutter.md)
- [CLI](docs/cli.md) · [tree 命令](.agents/skills/mobileuse/references/tree.md) · [iOS 接入与验收](sdk/ios/README.md) · [Flutter 接入与验收](sdk/flutter/README.md)
- [UI 操作设计](docs/architecture/ui-input.md) · [会话引用与实时定位](docs/adr/0017-session-node-references.md) · [操作调研](docs/research/ui-input.md) · [Flutter 调研](docs/research/flutter.md) · [GitHub Issues](https://github.com/MimicHunterZ/MobileUse/issues)
- [Demo、设备回归与离线报告](e2e/README.md)
