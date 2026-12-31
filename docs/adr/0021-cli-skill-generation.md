# 0021 CLI、命令帮助与 MobileUse Skill 共用命令定义

**Status: accepted**

Agent 在业务仓库中使用 `mobileuse` 时，通常只有 CLI 和已安装的 Skill。一次任务可能依次调用 `tree`、`find` 和 `tap`，这些命令共用设备锁和节点引用。为每条命令单独分发 Skill 会重复维护这些规则，也容易遗漏操作后的结果判断。

## 命令定义与解析

[命令定义](../../packages/cli/src/definitions/)由 CLI 维护，供[参数解析](../../packages/cli/src/argv.ts)、[帮助](../../packages/cli/src/help.ts)与[手册生成](../../scripts/skills/render.ts)共用。帮助字符串难以完整表达参数间的关系，RPC 方法与命令也并非一一对应。跨参数的判断留在[命令实现](../../packages/cli/src/commands/)中，例如 `find` 的各筛选条件都可选，合起来至少需要一个。

此前部分命令取重复参数的最后一个值，或忽略无关选项，容易选错设备或误判筛选结果。因此在发送前拒绝这类调用。[日志筛选](0024-log-streaming.md)确实需要多值，由命令显式声明。

## Skill 内容与分发

只分发一个完整的 [`mobileuse` Skill](../../.agents/skills/mobileuse/)，让调用方在业务仓库中就能查到跨命令流程与每条命令的处理方法。

[操作指导和示例](../../packages/cli/skill/)独立编写，按实现与实际回执审查。例如输入回执丢失时，手册要引导调用方核对业务状态，避免重复提交。[生成器检查](../../scripts/skills/generate.test.ts)只覆盖结构与生成结果。项目文档保留机制、开发步骤和设备验收，避免生成器依赖项目文档的章节或措辞。
