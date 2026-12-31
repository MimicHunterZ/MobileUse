---

name: mobileuse
description: 使用 mobileuse 调试 Android、iOS 模拟器和 Flutter 应用。查设备日志无需接入 SDK。适用于检查运行中的界面、按文本或标识定位控件、追踪控件的创建位置、发送触摸或按键、在当前输入框输入文本、执行应用内代码并核对操作结果。
metadata: { version: "{{CLI_VERSION}}", protocol-version: "{{PROTOCOL_VERSION}}" }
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
