# MobileUse

面向 AI Agent 的移动端运行时工具链（monorepo）：`muse` CLI + `mused`（本机常驻守护进程，TypeScript），Android SDK（Kotlin，minSdk 26），iOS SDK（Swift 内核 + 薄 ObjC 运行时层，iOS 15+）。

## 约定
- 默认简体中文；代码标识符与技术术语保持英文。
- 协议是三端唯一契约：改 SDK / `mused` / CLI 间消息前，先改协议定义，再改各端实现。
- 对 iOS SDK 运行 LSP 诊断时，在仓库根目录按 `Package.swift` 的最低部署版本构建 SwiftPM 依赖并使用同一模拟器目标。Apple Silicon 上使用 `--ios-target arm64-apple-ios15.0-simulator`。

## 包坐标
- npm：`@mimichunterz/mobileuse`（CLI，bin `muse`），其他包为 `@mimichunterz/mobileuse-<name>`。
- Maven：groupId `io.github.mimichunterz`，artifactId 以 `mobileuse-` 开头。
- Swift：模块 `MobileUse`。

## 文档
- 维护领域术语、架构、命令契约、调研和 ADR，或代码变更影响上述内容时，使用项目技能 [mobileuse-docs](.agents/skills/mobileuse-docs/SKILL.md)。
- `docs/design/discussion.md`（仅本地，不入库，如存在则参考）— 历史决策记录（D1…）；架构以 `docs/architecture.md` 为单一真源。
