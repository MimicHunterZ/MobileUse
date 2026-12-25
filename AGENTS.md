# MobileUse

默认用简体中文，保留英文代码标识和技术术语。Git 同步优先 rebase，快进合入，保持线性历史。

## 变更原则

- 首次发布前，CLI、守护进程、SDK 与协议同步演进。除非用户明确要求，不保留旧接口、兼容分支或回退逻辑。平台和第三方框架的目标版本支持保持不变。
- 跨边界改动先明确[职责](docs/architecture.md)、调用方预期和失败状态。由拥有状态的一层校验并完整发布更新。例如，多引擎采集中途失败时保留上次有效绑定。
- 从真实入口验证行为，用独立证据判断结果。例如用应用回调核对点击，避免仅凭发送回执判断命中。修复漏检时补充旧实现会失败的用例。

## 按任务查阅

- 准备版本、发布 SDK 或 CLI、排查发布失败时，先阅读[发布指南](docs/release.md)。
- 维护术语、架构、契约、调研或 ADR 时使用 [mobileuse-docs](.agents/skills/mobileuse-docs/SKILL.md)。现行系统边界以[系统架构](docs/architecture.md)为准。
- 审查重复编号前先读[会话引用唯一性验证](docs/research/live-target-resolution.md#会话引用唯一性验证)。未满足复查条件时沿用结论，不重复提报或重跑。
- 协议变更先改 [schema](protocol/schema/)，再运行 `pnpm run codegen`。工作区检查用 `pnpm run check`。各端构建与测试按 [CI](.github/workflows/ci.yml) 选择，设备场景见[验收入口](e2e/README.md)。
- iOS LSP 诊断前，在仓库根目录按 [Package.swift](Package.swift) 最低版本构建 SwiftPM 依赖。诊断使用同一模拟器目标，Apple Silicon 为 `--ios-target arm64-apple-ios15.0-simulator`。
