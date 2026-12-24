# `muse` CLI

用 `muse --help` 查看当前版本支持的命令和参数。仓库构建与示例操作见[本地开发与示例验证](development.md)。

## 版本与连接

[版本与连接](../.agents/skills/mobileuse/SKILL.md#版本与连接)说明如何核对本地工具和守护进程版本。[协议升级与重启](../.agents/skills/mobileuse/references/daemon-stop.md)说明停止旧进程和恢复会话的步骤。

## 1. 选择命令

| 目标 | 命令 | 使用条件 |
|---|---|---|
| 查看环境 | [devices](../.agents/skills/mobileuse/references/devices.md)、[apps](../.agents/skills/mobileuse/references/apps.md)、[locks](../.agents/skills/mobileuse/references/locks.md) | 分别查看设备、应用进程和设备锁 |
| 独占设备 | [lock](../.agents/skills/mobileuse/references/lock.md)、[unlock](../.agents/skills/mobileuse/references/unlock.md) | 申请或释放设备锁 |
| 读取当前界面 | [tree](../.agents/skills/mobileuse/references/tree.md)、[find](../.agents/skills/mobileuse/references/find.md) | 持锁并选定前台应用。每次查询都重新采集 |
| 定位或调试 | [locate](../.agents/skills/mobileuse/references/locate.md)、[eval](../.agents/skills/mobileuse/references/eval.md) | 持锁并选定应用。定位要求前台，求值的前台和线程要求见[对象与线程](../.agents/skills/mobileuse/references/eval.md#对象与线程) |
| 发送输入 | [tap](../.agents/skills/mobileuse/references/tap.md)、[doubletap](../.agents/skills/mobileuse/references/doubletap.md)、[longpress](../.agents/skills/mobileuse/references/longpress.md)、[swipe](../.agents/skills/mobileuse/references/swipe.md)、[drag](../.agents/skills/mobileuse/references/drag.md)、[key](../.agents/skills/mobileuse/references/key.md) | 必须持锁。使用引用或限定应用时检查目标进程和前台状态 |
| 管理守护进程 | [daemon status](../.agents/skills/mobileuse/references/daemon-status.md)、[daemon stop](../.agents/skills/mobileuse/references/daemon-stop.md) | 仅连接已有进程 |

## 2. 全局参数与环境变量

[全局参数与环境变量](../.agents/skills/mobileuse/SKILL.md#全局参数与环境变量)列出各选项的适用命令。多设备、多进程与跨命令操作见[选择设备与应用](../.agents/skills/mobileuse/SKILL.md#选择设备与应用)和[设备锁](../.agents/skills/mobileuse/SKILL.md#设备锁)。续期和取消机制见[设备锁与命令调度](architecture.md#4-设备锁与命令调度)。

## 3. 统一格式

| 概念 | 格式 | 示例 |
|---|---|---|
| 节点引用 | `@<ref>`：SDK 连接内指向原控件或页面的编号 | `@12` |
| 坐标 | `x,y`（全屏截图物理像素，以当前屏幕左上角为原点） | `540,1200` |
| 查询定位 | 在 `find` 中组合文本、类名和标识，选择结果里的引用 | `muse find 登录 --exact` |
| 手势时长与双击间隔 | `--duration`、`--interval` 使用正整数毫秒，不带后缀 | `--duration 800`、`--interval 100` |

节点生命周期与快照文件保留见[实时节点查询](architecture/live-node-queries.md#1-引用文件与基线)。文本展示与字段来源见[节点文本与元数据](architecture/tree-compression.md#现有-yaml-和-json)和[字段来源](architecture/ui-snapshot.md#字段来源)。

## 4. 查询与输入

[点击目标与示例](../.agents/skills/mobileuse/references/tap.md)和[输入结果](../.agents/skills/mobileuse/SKILL.md#判断输入结果)见命令手册。开发验证见[实时定位](architecture/ui-input.md#实时定位)、[输入失败回执](architecture/ui-input.md#输入失败回执)和[点击验收](../e2e/README.md#点击验收)。

## 5. 输出与退出码

`tree` 和 [UI 输入命令](../.agents/skills/mobileuse/SKILL.md#判断输入结果)成功时默认输出紧凑文本，指定 `--format json` 可读取 JSON 信封。其他命令成功及所有命令失败均返回 `{ok, command, data|error, meta}` JSON 信封。`muse tree --format yaml` 返回裸 YAML。格式与示例见 [tree](../.agents/skills/mobileuse/references/tree.md#输出)。

[JSON 信封与退出码](../.agents/skills/mobileuse/SKILL.md#输出与退出码)由 CLI 输出契约生成。搜索结果的字段、筛选条件和示例见 [find](../.agents/skills/mobileuse/references/find.md)。

[Android 设备报告 B09](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#B09) 记录了 `muse find --class EditText` 的结果。三个输入框的父节点 `@1035` 在压缩树中已折叠，仍可从搜索结果的 `parent` 字段定位。
