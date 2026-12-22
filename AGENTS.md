# MobileUse

面向 AI Agent 的移动端运行时工具链（`muse`、`mused`、Android / iOS / Flutter Debug SDK）；包坐标与版本以各包清单为准。

## 工程约束与检查

| 约束 | 检查 |
|---|---|
| 先改 `protocol/schema/` 再生成三端，禁手拼 JSON 或硬编码 RPC 名 | `pnpm run codegen:check` 检查生成物同步和 RPC 方法名，`pnpm run codegen` 同步生成物。JSON 写入边界由生成接口、编译和协议契约测试检查 |
| SDK 协议模型（`protocol`）与传输编解码（`transport`）物理分层，编解码与 RPC 分发收口为 `transport` 内部实现；宿主 `ext` 经 `HostExtensions` 传递，原生求值返回经 `EvalData` 表达，Dart 求值经生成的 `EvalDataWriter` 写入（[ADR 0020](docs/adr/0020-protocol-module-boundaries.md)） | 三端多模块编译器可见性、`pnpm run check:layers`、`pnpm run codegen:check` |
| Kotlin、Swift、Dart 生成器只引用同语言渲染模块、本语言模板和 `plan.ts` 的类型，共享决策由 `buildGenerationPlan` 负责 | `pnpm run check:layers`、`check-layers.test.ts` |
| TS / Gradle / SwiftPM 仅沿声明依赖的公开入口引用 | `pnpm run check:layers` |
| 能力按通用语义推导，禁按类名分支（[ADR 0006](docs/adr/0006-control-capabilities.md)） | `pnpm run check:capabilities` |
| TypeScript 检查、构建、类型与单测全量通过 | `pnpm run check` |
| 输入路由只读取设备信息并生成一个操作计划；手势只由设备后端提交 | `InputPlan`、`check:layers`、`discovery-refs-find.test.ts`（RPC → adb 提交次数） |
| 设备命令入队时续期，出队时复核原锁（[ADR 0014](docs/adr/0014-device-lock-and-command-execution.md)） | `LockManager.enqueueLocked`、`lock-manager.test.ts`（`pnpm run check`） |
| 取消命令只结束该命令对共享应用扫描的等待 | `AppLink.scanApps` 与 `scanInputApps` 必传 `AbortSignal`，`discovery-refs-find.test.ts`（`pnpm run check`） |
| 离线报告显示和下载的完整 JSON 与落盘快照一致，支持深层树 | `stringifyJsonIterative`、`checkJson` 与 `e2e/check-review.mjs`（`pnpm run check`） |
| CLI 核对响应结构和请求关联，JSON 树仅检查外层 | `matchesDaemonResult`、`bin.test.ts`（`pnpm run test`） |
| CLI 命令只通过方法契约调用守护进程 | `CallDaemon`、`bindDaemon`（`pnpm run typecheck`） |
| 会话引用使用正安全整数，换算失败不推进编号 | `RefSpace`、`discovery-refs-find.test.ts`（`pnpm run test`） |
| 搜索和引用输入使用本次查询的完整像素树，按编号定位前核对会话归属 | `RefSpace.freeze`、`requireRef`、`FrozenTree`、`GlobalRef`（`pnpm run typecheck`） |
| 采集文件名沿用请求 UUID，全局响应写出后推进差异基线 | `SnapshotStore.refresh`、`RpcConnection.startRequest`、`discovery-refs-find.test.ts`（`pnpm run check`） |
| Android / Kotlin SDK 编译与单测 | `(cd sdk/android && ./gradlew :mobileuse-protocol:test testDebugUnitTest)` |
| iOS / Swift SDK 编译与单测、Flutter Eval 编译边界 | `swift test && python3 scripts/protocol-compile-probes/check.py swift` |
| Flutter Android 桥接编译与单测 | `bash scripts/check-flutter-bridge.sh android`（从 Flutter SDK 读取 `flutterEngineVersion`） |
| Flutter iOS 单模块编译检查 | `flutter precache --ios && bash scripts/check-flutter-bridge.sh ios` |
| Flutter Dart 包分析、单测、协议编译边界 | `(cd sdk/flutter/mobileuse_flutter && dart analyze --fatal-infos && flutter test) && python3 scripts/protocol-compile-probes/check.py dart` |

## 发布前约定

**首次发布前无需向后兼容。** `muse`、`mused`、各端 SDK 和协议按同一份当前契约同步更新。允许直接修改或删除旧接口和字段，同步调整实现、测试和文档。除非用户明确要求，不为兼容历史版本新增或保留版本分支、旧接口、回退逻辑或测试矩阵。此约定不影响 Android、iOS 和第三方框架的目标版本支持。

## 跨边界变更

- **先定义契约，再改实现。** 修改跨模块或跨平台行为时，先明确由哪一层负责、调用方可以依赖什么，以及输入无效或操作失败时的行为。跨端语义以同一份契约为准，各端不要自行推断。
- **在边界守住契约。** 能机械判定、违反后会影响下游的约束，由负责该边界的代码检查。失败不得留下部分更新，也不得覆盖上一次有效状态。
- **用独立预期做回归。** 从受影响的实际入口验证可观察行为。修复漏检时，补一个旧实现会失败、新实现会通过的用例；关键预期来自契约，不由被测实现反算。

能客观判错且可能在运行时发生的问题，在运行时拦截；仅涉及源码或构建的规则，在 CI 检查；需要结合场景判断的事项，留给文档和代码审查。

## 人工约定

- 默认简体中文；代码标识符与技术术语保持英文。
- Git 分支同步与整合优先使用 `git rebase` 并快进合入，保持提交历史线性，避免产生 `merge` 提交。
- 审查会话引用重复编号或差异基线的编号唯一性时，先读[会话引用唯一性验证](docs/research/live-target-resolution.md#会话引用唯一性验证)。未满足复查条件时，沿用结论，不重复提报或重跑专项验收。
- iOS LSP 诊断须在仓库根目录按 `Package.swift` 最低版本构建 SwiftPM 依赖并用同目标模拟器（Apple Silicon：`--ios-target arm64-apple-ios15.0-simulator`）。
- 维护术语、架构、契约、调研或 ADR 使用 [mobileuse-docs](.agents/skills/mobileuse-docs/SKILL.md)。
- 架构以 [docs/architecture.md](docs/architecture.md) 为真源。
