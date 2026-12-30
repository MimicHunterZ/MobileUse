# `mobileuse` 命令导航

本页是 CLI 开发与命令维护索引。发布版的安装与上手流程见[项目首页](../README.md)，使用方法由随包生成的 [MobileUse 命令手册](../.agents/skills/mobileuse/SKILL.md)及其[命令索引](../.agents/skills/mobileuse/SKILL.md#命令索引)统一维护。

| 任务 | 参考页 |
|---|---|
| 宿主 SDK 接入 | [Android](../sdk/android/README.md) · [iOS](../sdk/ios/README.md) · [Flutter](../sdk/flutter/README.md) |
| 安装或更新手册 | [skill install](../.agents/skills/mobileuse/references/skill-install.md) |
| 安装或修复 Kotlin 求值工具链 | [setup android](../.agents/skills/mobileuse/references/setup-android.md) |
| 选择设备和应用 | [devices](../.agents/skills/mobileuse/references/devices.md)、[apps](../.agents/skills/mobileuse/references/apps.md)、[全局参数与环境变量](../.agents/skills/mobileuse/SKILL.md#全局参数与环境变量) |
| 管理设备锁 | [lock](../.agents/skills/mobileuse/references/lock.md)、[locks](../.agents/skills/mobileuse/references/locks.md)、[unlock](../.agents/skills/mobileuse/references/unlock.md) |
| 查询设备日志 | [logs](../.agents/skills/mobileuse/references/logs.md) |
| 查看界面与搜索控件 | [tree](../.agents/skills/mobileuse/references/tree.md)、[find](../.agents/skills/mobileuse/references/find.md) |
| 在开发机执行 TypeScript 脚本 | [run](../.agents/skills/mobileuse/references/run.md) |
| 定位源码与执行应用内代码 | [locate](../.agents/skills/mobileuse/references/locate.md)、[eval](../.agents/skills/mobileuse/references/eval.md) |
| 发送触摸与按键 | [tap](../.agents/skills/mobileuse/references/tap.md)、[doubletap](../.agents/skills/mobileuse/references/doubletap.md)、[longpress](../.agents/skills/mobileuse/references/longpress.md)、[swipe](../.agents/skills/mobileuse/references/swipe.md)、[drag](../.agents/skills/mobileuse/references/drag.md)、[gesture](../.agents/skills/mobileuse/references/gesture.md)、[key](../.agents/skills/mobileuse/references/key.md) |
| 编辑 Android 当前输入框 | [type](../.agents/skills/mobileuse/references/type.md)、[fill](../.agents/skills/mobileuse/references/fill.md)、[key action](../.agents/skills/mobileuse/references/key.md#触发编辑器动作) |
| 核对操作结果 | [判断输入结果](../.agents/skills/mobileuse/SKILL.md#判断输入结果)、[输出格式](../.agents/skills/mobileuse/SKILL.md#输出与退出码)、[错误处理与退出码](../.agents/skills/mobileuse/references/errors.md) |
| 核对版本与管理守护进程 | [daemon status](../.agents/skills/mobileuse/references/daemon-status.md)、[daemon stop](../.agents/skills/mobileuse/references/daemon-stop.md) |

开发与验证见[本地开发](development.md)和[系统架构](architecture.md)。修改命令时按[手册维护流程](../.agents/skills/mobileuse-docs/SKILL.md#同步命令手册)更新定义和操作指导。
