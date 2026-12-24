# `muse` 命令导航

[MobileUse 命令手册](../.agents/skills/mobileuse/SKILL.md)包含操作流程和[命令索引](../.agents/skills/mobileuse/SKILL.md#命令索引)。安装或升级 `@mimichunterz/mobileuse` 后执行 `muse skill install`，将同版本的手册写入 `~/.agents/skills/mobileuse`。项目级安装可用 `muse skill install --dir .agents/skills`。

也可从 GitHub 单独安装手册，例如在项目中为 Codex 执行以下命令。仓库默认分支可能领先于已安装的 CLI，请核对 `SKILL.md` 中的版本与 `muse --version` 的 `data.cli`。

```bash
npx skills add https://github.com/MimicHunterZ/MobileUse --skill mobileuse --agent codex
```

| 任务 | 参考页 |
|---|---|
| 复制接入提示词给 Coding Agent | [Android](../sdk/android/README.md) · [iOS](../sdk/ios/README.md) · [Flutter](../sdk/flutter/README.md) |
| 安装或更新手册 | [skill install](../.agents/skills/mobileuse/references/skill-install.md) |
| 选择设备和应用 | [devices](../.agents/skills/mobileuse/references/devices.md)、[apps](../.agents/skills/mobileuse/references/apps.md)、[全局参数与环境变量](../.agents/skills/mobileuse/SKILL.md#全局参数与环境变量) |
| 管理设备锁 | [lock](../.agents/skills/mobileuse/references/lock.md)、[locks](../.agents/skills/mobileuse/references/locks.md)、[unlock](../.agents/skills/mobileuse/references/unlock.md) |
| 查看界面与搜索控件 | [tree](../.agents/skills/mobileuse/references/tree.md)、[find](../.agents/skills/mobileuse/references/find.md) |
| 在开发机执行 TypeScript 脚本 | [run](../.agents/skills/mobileuse/references/run.md) |
| 定位源码与执行应用内代码 | [locate](../.agents/skills/mobileuse/references/locate.md)、[eval](../.agents/skills/mobileuse/references/eval.md) |
| 发送触摸与按键 | [tap](../.agents/skills/mobileuse/references/tap.md)、[doubletap](../.agents/skills/mobileuse/references/doubletap.md)、[longpress](../.agents/skills/mobileuse/references/longpress.md)、[swipe](../.agents/skills/mobileuse/references/swipe.md)、[drag](../.agents/skills/mobileuse/references/drag.md)、[key](../.agents/skills/mobileuse/references/key.md) |
| 核对操作结果 | [判断输入结果](../.agents/skills/mobileuse/SKILL.md#判断输入结果)、[输出与退出码](../.agents/skills/mobileuse/SKILL.md#输出与退出码) |
| 核对版本与管理守护进程 | [daemon status](../.agents/skills/mobileuse/references/daemon-status.md)、[daemon stop](../.agents/skills/mobileuse/references/daemon-stop.md) |

开发与验收见[本地开发](development.md)、[系统架构](architecture.md)和[设备验收](../e2e/README.md)。修改命令时按[手册维护流程](../.agents/skills/mobileuse-docs/SKILL.md#同步命令手册)更新定义和操作指导。
