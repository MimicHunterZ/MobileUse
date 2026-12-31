---
name: mobileuse-docs
description: 维护 MobileUse 术语、架构、ADR、调研记录和命令手册，核对文档与实际行为的差异。
---

# MobileUse 文档维护

先核对改动涉及的[系统边界](../../../docs/architecture.md)、调用入口和实测结果。同一事实只维护一处，其他页面用相对链接。例如[旧快照策略](../../../docs/adr/0001-current-snapshot.md)保留原取舍，引用有效期查[实时查询](../../../docs/architecture/live-node-queries.md)。

## 选择记录位置

- [术语表](../../../GLOSSARY.md)只定义项目特有概念，遇到歧义用失败案例区分。[架构专题](../../../docs/architecture/)说明当前状态归属、数据流与失败路径。
- 同时满足难以逆转、背景难以推断、有真实备选方案时才写 [ADR](../../../docs/adr/)。记录决定及代价，被替代时从旧记录指向新决定。未决问题留在 [Issues](https://github.com/MimicHunterZ/MobileUse/issues)。
- [调研](../../../docs/research/)保留环境、提交、对照、实验结果和复验条件。[项目首页](../../../README.md)和各平台 SDK README 面向使用者，仓库构建与设备验收放在[本地开发](../../../docs/development.md)。

## 同步命令手册

对照解析、帮助和实际回执更新[命令定义](../../../packages/cli/src/definitions/)。跨参数约束同时核对[命令实现](../../../packages/cli/src/commands/)与正反例。按 [ADR 0021](../../../docs/adr/0021-cli-skill-generation.md) 分工，在[手册源文](../../../packages/cli/skill/)补操作顺序、场景与重试判断，通用恢复步骤集中到[错误处理](../../../packages/cli/skill/references/errors.md)。

运行 `pnpm run skills:generate`。如发现分发页被人工编辑，先保存差异并把有效内容移回源文。将[完整分发目录](../mobileuse/)单独复制到仓库外，用本次构建的 CLI 核对示例与失败路径。已安装 skill-creator 时对副本运行 `scripts/quick_validate.py`。随源文交付生成结果，运行 `pnpm run check`。

## 验证

改调研中的历史引用时，在包含对应提交的仓库执行 `pnpm run docs:history`。渲染改动过的 Mermaid 图并核对跨线程顺序。用真实协议或回执核对示例，比较同次采集的不同展示时读取同一个 `snapshotPath`。仅改文档运行 `pnpm exec vitest run scripts/docs.test.ts`，提交前运行 `git diff --check`。
