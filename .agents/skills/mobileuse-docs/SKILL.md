---

name: mobileuse-docs
description: 维护 MobileUse 的领域术语、架构决策和项目文档。用于讨论并确定概念边界、记录 ADR、整理原型与调研、同步代码变更后的架构和命令契约，以及检查文档与实现的偏差。
---

# MobileUse 文档维护

先看仓库根目录的 `AGENTS.md` 和 [系统架构](../../../docs/architecture.md)，按改动范围查阅相关文档。用户要求先讨论或只审核时，列出差异、依据和建议，暂不写入。

## 写作边界（`no-prose`）

只记录代码、类型和构建配置无法直接表达的内容：**跨边界职责、运行时不变量、ADR 取舍、领域术语与对外/Agent 契约**。不要在文档中复述：

- 仓库目录树或包坐标列表（真源在 `package.json`、`build.gradle.kts`、`Package.swift`、`pubspec.yaml`）
- 协议 JSON 示例或线格式帧结构（真源在 `protocol/schema/`）
- `pnpm run check` 子脚本清单或 CI Job 枚举（真源在 `package.json`、`.github/workflows/ci.yml`）
- 已由 `codegen:check`、`check:layers`、`check:capabilities` 或类型检查强制保证的规则

## 选择记录位置

同一规则只在一处维护，其他页面用相对链接引用（下表路径相对仓库根目录）。

| 变化           | 维护位置                                                          | 写什么                                                            |
| -------------- | ----------------------------------------------------------------- | ----------------------------------------------------------------- |
| 领域概念       | `GLOSSARY.md`                                                     | 统一名称、含义、适用范围和易混用词                                |
| 重要取舍       | `docs/adr/NNNN-slug.md`                                           | 背景、决定、选择理由及必要代价                                    |
| 系统边界       | `docs/architecture.md`                                            | 进程与模块边界、关键运行时不变量和专题入口                        |
| 运行机制       | `docs/architecture/<主题>.md`                                     | 现行数据流、状态、失败路径和扩展边界                              |
| 命令行为       | `docs/cli.md`、`docs/commands/<命令>.md`                          | `cli.md` 维护全局契约与命令总览；命令页维护参数、输出、错误与示例 |
| 宿主接入       | `sdk/<平台>/README.md`                                            | 依赖、构建注意事项、迁移和可复现的验收命令                        |
| 调研与原型     | `docs/research/<主题>.md`                                         | 环境、源码依据、对照方案、实验结果、限制与提交                    |
| 进度与待决问题 | [GitHub Issues](https://github.com/MimicHunterZ/MobileUse/issues) | 主规格、子任务依赖、验收条件与讨论草案                            |

优先更新现有章节；新增专题时从对应总览链接过去。`docs/design/discussion.md` 仅供本地参考，禁止提交，也禁止从入库文档链接它。

## 术语、ADR 与同步

- **术语（[术语表](../../../GLOSSARY.md)）**：只收录项目特有概念，用粗体词条加一两句定义，必要时用 `_避免_` 标明歧义词；遇到边界模糊时用失败路径和具体场景检验。
- **ADR**：仅当决定同时满足**逆转成本高、缺少背景难以理解、存在真实替代方案**时新增；沿用四位编号，替代旧决策时在旧记录标明替代关系。
- **随实现维护**：协议先改 `protocol/schema/` 再 `pnpm run codegen`；原型落地后把正式机制迁入架构/命令页，未采用方案留在调研记录；只更新受影响的章节（如跨框架回填查 [快照内核](../../../docs/architecture/ui-snapshot.md)、Flutter 就绪状态查 [Flutter 架构](../../../docs/architecture/flutter.md)、Agent 输出或错误查 [tree 命令契约](../../../docs/commands/tree.md)）。
- **表达格式**：简体中文结论，保留实际类名与字段名；跨进程/线程顺序用时序图，映射用表格；合并重复描述，保留边界条件与可复现细节。

## 验证

- 移动、改名或调整标题后，用 `rg` 检查旧路径、相对链接和 `#锚点` 引用；渲染改动过的 Mermaid 图。
- 按真实 schema、序列化逻辑或 CLI 输出核对 YAML/JSON 示例；对照同一快照时只采集一次，从 `snapshotPath` 读取完整 JSON 核对。设备报告可按 [示例验收技能](../mobileuse-android-demo-review/SKILL.md) 刷新。
- 运行 `git diff --check` 检查格式问题。
