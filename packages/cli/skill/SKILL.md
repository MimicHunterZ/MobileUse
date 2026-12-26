---

name: mobileuse
description: 使用 mobileuse 查询 Android 设备与 iOS 模拟器日志，调试已接入 MobileUse 的 Android、iOS 模拟器和 Flutter 应用。适用于检查运行中的界面、按文本或标识定位控件、追踪控件的创建位置、发送触摸或按键、执行应用内代码、查询应用与系统日志并核对操作结果。
metadata: { version: "{{CLI_VERSION}}", protocol-version: "{{PROTOCOL_VERSION}}" }
---

# MobileUse

按任务从文末索引选择参考页。要操作界面，先选择设备和应用、持锁，再查询并确认目标。执行一次输入后核对业务结果，最后释放本次申请的锁。[计数器示例](references/tap.md#示例)演示如何处理多匹配、点击失败和退出清理。

## 选择设备与应用

用 `mobileuse devices` 查看设备和锁状态，选定在线设备后将 `id` 设为 `MOBILEUSE_DEVICE`。用 `mobileuse apps` 扫描已连接的应用进程。设备在线时，目标应用仍可能未连接或在后台。

`tree`、`find`、`locate`、`eval` 和按引用输入需要唯一匹配的已连接进程。只有一个进程时可省略应用。多个应用时用 `--app` 或 `MOBILEUSE_APP` 指定应用标识，同一应用多个进程时指定 `<appId>:<pid>`，也可直接使用 `apps` 返回的 `target`。后台进程同样参与匹配，前台状态单独检查。未限定应用的坐标输入、从屏幕中心开始的滑动和按键直接操作设备。

## 设备锁

`tree`、`find`、`locate`、`eval`、`logs`、`logs export` 和全部输入命令都需要设备锁。同一把锁可跨调用、跨应用复用，持锁命令从锁确定设备。指定的设备与锁冲突时返回 `INVALID_ARGS`。

已有任务锁时沿用原锁和释放约定。需要新锁时执行 `mobileuse lock`，成功后将 `data.lockId` 设为 `MOBILEUSE_LOCK`。持锁操作入队时续期，锁自然到期后已开始的操作继续执行，尚未开始或后续操作需重新申请锁。

任务结束前按需[导出日志](references/logs-export.md)，再用 `mobileuse unlock` 释放本次申请的锁。归属不明时先用 `mobileuse locks` 核对，避免用 `unlock --force` 中断其他持有者的操作。

## 版本与连接

用 `mobileuse --version` 核对本地 CLI，用 `mobileuse daemon status` 核对运行中的守护进程，用 `mobileuse apps` 检查应用内 SDK。

CLI、`mobileuse-daemon` 和目标应用的 SDK 必须使用相同的协议版本。发现不一致时，按[升级步骤](references/daemon-stop.md)只更新落后的一端，再扫描确认。其他应用的版本冲突不影响已连接的目标。

## 查询控件

用 `mobileuse tree` 查看页面层级，用 `tree @ref` 展开当前子树，用 `mobileuse find` 按条件搜索。三者都会重新采集。核对同一次采集的完整界面时，读取该次的 `snapshotPath`。

节点引用 `@ref` 绑定同一设备、应用进程及 SDK 连接中的原控件或页面。重新采集、界面重排、退到后台或换锁均保留仍存活的绑定。原实例销毁、SDK 重连或守护进程重启后，重新查询引用。列表可能用同一控件展示另一条记录，滚动或刷新后先复查文本、相邻内容和所属区域，再操作目标。遇到 `STALE_REF` 时重新查询，遇到 `OFFSCREEN` 时先滚动至可见区域再确认。多个同名控件需结合父节点、相邻文本和业务区域消除歧义，无法确认时停止操作。

用 `mobileuse locate` 查询控件的创建位置。需检查运行时对象或执行代码时，按 [eval 参考页](references/eval.md)选择运行时与目标。求值失败时检查 `error.data.execution`，写入状态不明时先核实业务结果。

在开发机执行 TypeScript 脚本时使用 [run](references/run.md)，通过 `return` 选择需要保留的 JSON 数据。

## 调用与结果

用 `mobileuse --help` 查看已安装版本的全部用法。命令后加 `--help` 也会返回 `data.commands`，无需补齐目标或读取求值文件。

显式选项优先于环境变量。重复选项（包括长短别名并用）、不适用的选项和多余的位置参数会触发 `INVALID_ARGS`。值与选项名冲突时可写成 `--id=--help`。

`tree` 和输入命令成功时默认输出紧凑文本，可用 `--format json` 获取 JSON 信封。`tree --format yaml` 输出裸 YAML。`logs --follow` 按页输出 JSON 信封。其他命令成功时返回 JSON。退出码 5 和 9 为预留映射。

## iOS 模拟器输入条件

触摸和按键使用的主机辅助程序以 macOS 15.6 为最低部署目标，开发机还需满足所选 Xcode 的系统要求。遇到 `UNSUPPORTED` 时，先检查系统共享的 CoreSimulator 版本是否低于 1155.4，再确认当前 Xcode 的 SimulatorKit 提供所需的 Indigo HID 服务。

触摸还要确认屏幕方向。CoreSimulator 无法报告方向时，需在 Apple Silicon 的 iOS 15.0 或更高版本模拟器中运行随包提供的方向查询程序。方向仍未知时停止发送。

## 判断输入结果

`tap`、`doubletap`、`longpress`、`swipe`、`drag` 和 `key` 都需持锁。操作前确定要核实的页面变化或应用回调。脚本用 `--format json` 读取回执，`--pretty` 只缩进 JSON，单独使用仍按默认格式输出。

| 发送状态                                | 处理                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 文本首行 `sent` 或 `data.delivery=sent` | 设备后端已完成发送。核实目标页面、计数或其他业务状态。                                                             |
| `error.data.delivery=not_sent`          | 确认未发送。修正参数、设备锁或操作目标后再执行。                                                                   |
| `error.data.delivery=unknown`           | 输入可能已生效，例如请求写出后本地超时、断连或回执异常。保留错误和退出码，先独立查询界面或业务记录，避免自动重发。 |

发送未知时，`error.data.release=confirmed` 表示后端已确认触点抬起或按键释放，之前的按压和释放仍可能触发动作。`release=unknown` 时释放也未经确认，先检查设备状态。业务结果仍不明确时停止后续提交。

### 操作日志

Android 查看启动异常、未选进程或未接入 SDK 的应用时，持锁后直接用 `mobileuse logs --scope all --filter 'is:crash | is:stacktrace'`。可按[包名、进程或标签](references/logs.md#android-设备历史和过滤)调整查询。首次读取也包含设备仍保留的加锁前历史。

iOS 模拟器可先执行 `mobileuse logs --scope all --filter 'type:error type:fault'` 开启统一日志。要读取尚未启动应用的 `print` 或 stderr，使用 [`logs --launch <bundle-id>`](references/logs.md#ios-模拟器与-xcode-控制台)。这会启动应用，已运行时保留原进程。

需要核对应用回调时，先用 [logs --mark](references/logs.md) 确认目标通道。绑定应用的输入会在紧凑文本末尾附一行 `logs:`，JSON 使用 `data.logs`。发送状态未知时也可检查 `error.data.logs`。保存其中的 `cursor`，用 `mobileuse logs --after "$CURSOR"` 回查输入发送之前取得的位置。日志问题不改变发送状态，避免为补日志重发输入。

`logs.state` 表示采集状态，`warnings` 和 `errors` 统计截至回执生成时已收到的目标应用警告与错误。覆盖不完整时改看 `reason`，缺少计数时按未知处理。迟到的日志可用原游标配合 `--wait` 查询。

### 操作后的界面

通过引用、`--app` 或 `MOBILEUSE_APP` 绑定应用且应用支持采集时，发送完成后会等待界面刷新并采集一次。未绑定应用或应用不支持采集时，JSON 省略 `data.ui`，需另行观察。

差异基线取同一 SDK 连接上次成功返回的全局 `tree` 或操作后界面。切换输出格式共用基线。`tree @ref` 与 `find` 保留原基线，重新连接后重新建立基线。

| 紧凑文本          | JSON 的 `data.ui.kind` | 判断                                                                                                         |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| 全局紧凑树        | `full`                 | 尚无基线。读取 `text` 查看全局界面。                                                                         |
| `diff:`           | `diff`                 | 相对 `baseSnapshotId` 的变化，可能包含两次观察之间的异步更新。                                               |
| `ui: unavailable` | `unavailable`          | 已发送，采集失败。查看 `code` 和 `message`。保留原基线，恢复前台或连接后用 `tree` 或 `find` 复查，避免重发。 |

文本比较默认展示树。`+` 表示进入，`-` 表示离开，`~` 表示变化。整棵子树增删时只标记根，未标记行提供上下文或新增后代。字段清除用 `字段=null`。列表项滚出视口也可能显示为移除。`diff: none` 仅表示展示树当前没有变化。若仍在加载或播放动画，等待后重新观察预期状态。

JSON 比较完整树。按引用查看 `added` 和 `changed`，用 `removed` 查离开的编号。变更只列变化的顶层字段，清除字段用 `null`。`parent` 为父引用，根为 `null`，`index` 从 0 开始。屏幕信息变化时附带 `screen`。`full` 和 `diff` 都可用 `snapshotId` 和 `snapshotPath` 核对同次采集的完整记录。
