# MobileUse

面向 AI Agent 的移动端运行时工具链（`muse`、`mused`、Android / iOS / Flutter Debug SDK）；包坐标与版本以各包清单为准。

## 工程约束与检查

| 约束 | 检查 |
|---|---|
| 先改 `protocol/schema/` 再生成三端，禁手拼 JSON 或硬编码 RPC 名 | `pnpm run codegen:check`（同步：`pnpm run codegen`） |
| TS / Gradle / SwiftPM 仅沿声明依赖的公开入口引用 | `pnpm run check:layers` |
| 能力按通用语义推导，禁按类名分支（[ADR 0006](docs/adr/0006-control-capabilities.md)） | `pnpm run check:capabilities` |
| TypeScript 检查、构建、类型与单测全量通过 | `pnpm run check` |
| Android / Kotlin SDK 编译与单测 | `(cd sdk/android && ./gradlew :mobileuse-protocol:test testDebugUnitTest)` |
| iOS / Swift SDK 编译与单测 | `swift test` |
| Flutter Android 桥接编译与单测 | `bash scripts/check-flutter-bridge.sh android`（从 Flutter SDK 读取 `flutterEngineVersion`） |
| Flutter iOS 单模块编译检查 | `flutter precache --ios && bash scripts/check-flutter-bridge.sh ios` |
| Flutter Dart 分析与测试 | `(cd sdk/flutter/mobileuse_flutter && dart analyze --fatal-infos && flutter test)` |

## 人工约定

- 默认简体中文；代码标识符与技术术语保持英文。
- iOS LSP 诊断须在仓库根目录按 `Package.swift` 最低版本构建 SwiftPM 依赖并用同目标模拟器（Apple Silicon：`--ios-target arm64-apple-ios15.0-simulator`）。
- 维护术语、架构、契约、调研或 ADR 使用 [mobileuse-docs](.agents/skills/mobileuse-docs/SKILL.md)。
- 架构以 [docs/architecture.md](docs/architecture.md) 为真源。
