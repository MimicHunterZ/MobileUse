---

name: mobileuse
description: 使用 mobileuse 调试 Android、iOS 模拟器和 Flutter 应用。查设备日志无需接入 SDK。适用于检查运行中的界面、按文本或标识定位控件、追踪控件的创建位置、发送触摸或按键、在当前输入框输入文本、执行应用内代码并核对操作结果。
metadata: { version: "0.2.0", protocol-version: "2" }
---

# MobileUse

操作界面时先选设备和应用、持锁，再查询并确认目标。输入一次后核对业务结果，最后释放本次申请的锁。见[计数器示例](references/tap.md#示例)和[错误处理](references/errors.md)。

## 选择设备与应用

用 `mobileuse devices` 选定在线设备，把 `id` 设为 `MOBILEUSE_DEVICE`。再用 `mobileuse apps` 扫描进程。设备在线时，目标应用仍可能未连接或在后台。

界面查询、源码定位、求值、按引用输入和编辑操作都需要唯一匹配的已连接进程。只有一个进程时可省略应用，否则用 `--app` 或 `MOBILEUSE_APP` 指定 `apps` 返回的 `target`。后台进程也参与匹配。未限定应用时，坐标输入、从屏幕中心开始的滑动和物理按键直接操作设备。

## 设备锁

`logs`、`tree`、`find`、`locate`、`eval` 和全部输入命令都需要设备锁。锁决定目标设备，可跨调用、跨应用复用。

已有任务锁时沿用原锁和释放约定。需要新锁时执行 `mobileuse lock`，成功后将 `data.lockId` 设为 `MOBILEUSE_LOCK`。

监听 `logs` 时可继续操作设备。监听只在开始时续期，其他持锁命令在入队时续期。锁自然到期后，已开始的操作继续执行，后续操作需重新申请锁。

任务结束后用 `mobileuse unlock` 释放本次申请的锁。归属不明时先用 `mobileuse locks` 核对，避免用 `unlock --force` 中断其他持有者的操作。

## 版本与连接

用 `mobileuse --version` 和 `mobileuse daemon status` 核对本地 CLI 与运行中守护进程的协议版本，再用 [`mobileuse apps`](references/apps.md) 检查目标应用是否已连接、有无协议冲突。三端的协议版本须一致。按[升级步骤](references/daemon-stop.md)更新落后的一端后再扫描。其他应用的版本冲突不影响已连接的目标。

## 查询控件

用 `mobileuse tree` 查看页面层级，用 `tree @ref` 展开当前子树，用 `mobileuse find` 按条件搜索。三者都会重新采集。核对同一次采集的完整界面时，读取该次的 `snapshotPath`。

`@ref` 绑定同一设备、应用进程及 SDK 连接中的原控件或页面。重新采集、重排、退到后台或换锁后，存活的绑定仍可用。原实例销毁、SDK 重连或守护进程重启后需重新查询。列表可能用同一控件显示另一条记录。滚动、刷新或遇到同名控件时，核对父节点、相邻文本和业务区域，无法确认就停止操作。

检查运行时对象前，按 [eval](references/eval.md) 选择运行时与目标。首次使用 Android 原生 Kotlin 求值时先执行 [setup android](references/setup-android.md)。求值失败时查看 `error.data.execution`，写入状态不明时先核实业务结果。

在开发机编排多条命令时使用 [run](references/run.md)，通过 `return` 选择需要保留的 JSON 数据。

## 调用与结果

`mobileuse --help` 或命令后的 `--help` 在 `data.commands` 返回全部用法，无需读取求值文件。

显式选项优先于环境变量。值与选项名冲突时可写成 `--id=--help`。

`tree` 和输入命令成功时默认输出紧凑文本，Shell 脚本解析回执时用 `--format json`。`tree --format yaml` 输出裸 YAML。`logs` 逐行输出 JSON，错误写入 stderr。其他命令成功时返回 JSON。

## 判断输入结果

操作前确定要核实的页面变化或应用回调。自定义路径或多指触摸用 [gesture](references/gesture.md#选择坐标系) 一次提交全部轨迹。

Android（View、Compose、Flutter）和 iOS 模拟器（UIKit、SwiftUI、Flutter）的输入框先用 `tap @ref` 聚焦，再确认焦点。用 [type](references/type.md) 在光标处输入或替换选区，用 [fill](references/fill.md) 替换全文或清空。应用可能过滤文字或切换焦点，先复查实际内容和当前编辑器，确需搜索、提交或跳到下一项时再执行 [key action](references/key.md#触发编辑器动作)。

| 发送状态                                | 处理                                                                   |
| --------------------------------------- | ---------------------------------------------------------------------- |
| 文本首行 `sent` 或 `data.delivery=sent` | 核实目标页面、计数或其他业务状态。                                     |
| `error.data.delivery=not_sent`          | 修正参数、设备锁或操作目标后再执行。                                   |
| `error.data.delivery=unknown`           | 操作可能已生效。保留错误和退出码，先查询界面或业务记录，禁止自动重发。 |

触摸或物理按键中断后，`error.data.release=confirmed` 表示触点或按键已释放，已经触发的操作仍可能生效。`release=unknown` 时先检查设备是否仍在按压。`type`、`fill` 和 `key action` 通过 SDK 执行，省略 `release`。业务结果仍不明确时停止后续提交。

### 操作后的界面

`type`、`fill` 和 `key action` 成功时必有 `data.ui`，采集失败时其 `kind` 为 `unavailable`。其他输入通过引用、`--app` 或 `MOBILEUSE_APP` 绑定支持采集的应用后，也会等待界面刷新并采集一次。回执缺少 `data.ui` 时需另行观察。

同一 SDK 连接内，各格式共用上次成功返回的全局 `tree` 或操作后界面作为差异基线。`tree @ref` 和 `find` 保留原基线，重连后重新建立。

| 紧凑文本          | JSON 的 `data.ui.kind` | 判断                                                                                                         |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| 全局紧凑树        | `full`                 | 尚无基线。读取 `text` 查看全局界面。                                                                         |
| `diff:`           | `diff`                 | 相对 `baseSnapshotId` 的变化，可能包含两次观察之间的异步更新。                                               |
| `ui: unavailable` | `unavailable`          | 已发送，采集失败。保留原基线。检查 `code` 和 `message`，恢复前台或连接后用 `tree` 或 `find` 复查，避免重发。 |

文本比较默认展示树。`+` 表示进入，`-` 表示离开，`~` 表示变化。整棵子树增删时只标记根，未标记行提供上下文或新增后代。字段清除用 `字段=null`。列表项滚出视口也可能显示为移除。`diff: none` 仅表示展示树当前没有变化。若仍在加载或播放动画，等待后重新观察预期状态。

JSON 比较完整树。按引用查看 `added` 和 `changed`，用 `removed` 查离开的编号。变更只列变化的顶层字段，清除字段用 `null`。`parent` 为父引用，根为 `null`，`index` 从 0 开始。屏幕信息变化时附带 `screen`。`full` 和 `diff` 都可用 `snapshotId` 和 `snapshotPath` 核对同次采集的完整记录。

## 全局参数与环境变量

| 参数 | 环境变量 | 默认值 | 适用命令 | 说明 |
| --- | --- | --- | --- | --- |
| `-d, --device <id>` | `MOBILEUSE_DEVICE` | — | `apps`、`lock`、`unlock`、`tree`、`find`、`locate`、`eval`、`logs`、`run`、`swipe`、`drag`、`gesture`、`tap`、`doubletap`、`longpress`、`type`、`fill`、`key` | 选择设备，持锁时须与锁绑定的设备一致（设备标识） |
| `-a, --app <appId>[:<pid>]` | `MOBILEUSE_APP` | — | `tree`、`find`、`locate`、`eval`、`run`、`swipe`、`drag`、`gesture`、`tap`、`doubletap`、`longpress`、`type`、`fill`、`key` | 选择应用，多进程时指定 PID。也可使用 mobileuse apps 返回的完整目标（应用标识和可选的进程号） |
| `-l, --lock <lockId>` | `MOBILEUSE_LOCK` | — | `unlock`、`tree`、`find`、`locate`、`eval`、`logs`、`run`、`swipe`、`drag`、`gesture`、`tap`、`doubletap`、`longpress`、`type`、`fill`、`key` | 复用本次任务持有的设备锁（设备锁标识） |
| `--timeout <duration>` | — | `10s` | `devices`、`apps`、`lock`、`locks`、`unlock`、`daemon status`、`daemon stop`、`tree`、`find`、`locate`、`eval`、`logs`、`run`、`swipe`、`drag`、`gesture`、`tap`、`doubletap`、`longpress`、`type`、`fill`、`key` | 单次调用超时（正整数，后接单位 `ms`、`s`、`m`、`h`，最多 `2147483647ms`） |
| `--pretty` | — | 关闭 | `devices`、`apps`、`lock`、`locks`、`unlock`、`setup android`、`skill install`、`daemon status`、`daemon stop`、`tree`、`find`、`locate`、`eval`、`run`、`swipe`、`drag`、`gesture`、`tap`、`doubletap`、`longpress`、`type`、`fill`、`key` | 缩进 JSON，保留原输出格式 |
| `-h, --help` | — | 关闭 | 全部 | 查看全部命令用法，无需补齐执行参数 |
| `-v, --version` | — | 关闭 | 全部 | 查看 CLI、守护进程和协议版本，优先于帮助 |

## 输出与退出码

成功的 JSON 信封包含 `ok`、`command`、`data`、`meta`。所有命令失败时均返回 JSON，包含 `ok`、`command`、`error`、`meta`。

错误对象含 `code`、`message`，可选的 `error.data` 提供额外信息。`meta.schema` 为 `mobileuse.v1`，`meta.ms` 为本次调用耗时（毫秒）。

退出码 0 表示成功。非零退出码见[退出码对照表](references/errors.md#退出码)。

### 输入失败回执

| `error.data.delivery` | `error.data.release` |
| --- | --- |
| `not_sent` | 不返回 |
| `unknown` | 不返回 |
| `unknown` | `unknown` |
| `unknown` | `confirmed` |

## 命令索引

- [devices](references/devices.md) 列出已发现的设备及各自的锁状态。
- [apps](references/apps.md) 扫描并列出与守护进程建立 SDK 会话的应用进程。
- [lock](references/lock.md) 为本次任务申请整台设备的独占锁。
- [locks](references/locks.md) 查看全部有效设备锁的备注和剩余时间。
- [unlock](references/unlock.md) 释放本次任务持有的锁，或按设备强制解锁。
- [setup android](references/setup-android.md) 检查本机 Android 编译环境，安装或修复 Kotlin 求值工具链。
- [skill install](references/skill-install.md) 安装或更新当前 CLI 随附的 mobileuse Skill。
- [daemon status](references/daemon-status.md) 查看守护进程的运行状态、版本和连接统计。
- [daemon stop](references/daemon-stop.md) 请求停止守护进程，断开应用会话并释放设备锁。
- [tree](references/tree.md) 采集当前界面，查看全局层级或展开指定的控件、页面。
- [find](references/find.md) 在当前界面的完整树中搜索控件。
- [locate](references/locate.md) 按引用查询控件的创建调用、资源声明或创建栈。
- [eval](references/eval.md) 在已连接的应用中执行 Kotlin、Swift 或 Dart，检查或修改运行中的对象。
- [logs](references/logs.md) 查询或实时监听 Android 和 iOS 模拟器日志。
- [run](references/run.md) 在开发机执行 TypeScript 脚本，返回脚本选取的 JSON 数据。
- [swipe](references/swipe.md) 按方向或两个坐标直线滑动，用于滚动页面或列表。
- [drag](references/drag.md) 按住目标，沿直线拖至另一目标或按方向移动。
- [gesture](references/gesture.md) 在同一时间轴上执行单指或多指轨迹，用于缩放、旋转和自定义路径。
- [tap](references/tap.md) 按控件引用或全屏坐标点击一次。
- [doubletap](references/doubletap.md) 在同一位置连续点击两次。
- [longpress](references/longpress.md) 按住控件或全屏坐标，在原处抬起。
- [type](references/type.md) 在当前输入框的光标处插入文字，或替换选区。
- [fill](references/fill.md) 替换当前输入框的全部内容，传空串可清空。
- [key](references/key.md) 发送一次设备按键，或触发当前编辑器声明的动作。

<!-- Generated by MobileUse: 998372a893314b47cfa98ee7d7068b8f6f2753a914a48b81495ed9247aaccecc -->
