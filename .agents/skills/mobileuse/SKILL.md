---

name: mobileuse
description: 使用 muse 调试已接入 MobileUse 的 Android、iOS 模拟器和 Flutter 应用。适用于检查运行中的界面、按文本或标识定位控件、发送触摸或按键并核对操作结果。
---

# MobileUse

## 选择设备与应用

用 `muse devices` 查在线设备，`muse apps` 查已连接应用。选定设备和应用后设置 `MUSE_DEVICE` 和 `MUSE_APP`。多个进程匹配时指定应用标识和 PID，单独核对目标是否在前台。

复用当前任务的设备锁。若需新锁，执行 `muse lock`，成功后将 `data.lockId` 设为 `MUSE_LOCK`，任务结束时用 `muse unlock` 释放本次申请的锁。

## 查询控件

用 `muse tree` 查看页面层级，用 `muse find` 按条件搜索。先确认控件所属区域和业务对象，再使用返回的节点引用。列表滚动或内容刷新后重新确认目标，应用重连后重新查询引用。

## 调用与结果

显式选项优先于环境变量。重复选项（包括长短别名并用）、不适用的选项和多余的位置参数会触发 `INVALID_ARGS`。值与选项名冲突时可写成 `--id=--help`。

`tree` 和输入命令成功时默认输出紧凑文本，可用 `--format json` 获取 JSON 信封。`tree --format yaml` 输出裸 YAML。其他命令成功时返回 JSON。退出码 5 和 9 为预留映射。

## 判断输入结果

`tap`、`doubletap`、`longpress`、`swipe`、`drag` 和 `key` 都需持锁。操作前确定要核实的页面变化或应用回调。脚本用 `--format json` 读取回执，`--pretty` 只缩进 JSON，单独使用仍按默认格式输出。

| 发送状态                                | 处理                                                                                                               |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| 文本首行 `sent` 或 `data.delivery=sent` | 设备后端已完成发送。核实目标页面、计数或其他业务状态。                                                             |
| `error.data.delivery=not_sent`          | 确认未发送。修正参数、设备锁或操作目标后再执行。                                                                   |
| `error.data.delivery=unknown`           | 输入可能已生效，例如请求写出后本地超时、断连或回执异常。保留错误和退出码，先独立查询界面或业务记录，避免自动重发。 |

发送未知时，`error.data.release=confirmed` 表示后端已确认触点抬起或按键释放，之前的按压和释放仍可能触发动作。`release=unknown` 时释放也未经确认，先检查设备状态。业务结果仍不明确时停止后续提交。

### 操作后的界面

通过引用、`--app` 或 `MUSE_APP` 绑定应用且应用支持采集时，发送完成后会等待界面刷新并采集一次。未绑定应用或应用不支持采集时只有发送回执，JSON 省略 `data.ui`，需另行观察。

差异基线取同一 SDK 连接上次成功返回的全局 `tree` 或操作后界面。切换输出格式共用基线。`tree @ref` 与 `find` 保留原基线，重新连接后重新建立基线。

| 紧凑文本          | JSON 的 `data.ui.kind` | 判断                                                                                                         |
| ----------------- | ---------------------- | ------------------------------------------------------------------------------------------------------------ |
| 全局紧凑树        | `full`                 | 尚无基线。读取 `text` 查看全局界面。                                                                         |
| `diff:`           | `diff`                 | 相对 `baseSnapshotId` 的变化，可能包含两次观察之间的异步更新。                                               |
| `ui: unavailable` | `unavailable`          | 已发送，采集失败。查看 `code` 和 `message`。保留原基线，恢复前台或连接后用 `tree` 或 `find` 复查，避免重发。 |

文本比较默认展示树。`+` 表示进入，`-` 表示离开，`~` 表示变化。整棵子树增删时只标记根，未标记行提供上下文或新增后代。字段清除用 `字段=null`。列表项滚出视口也可能显示为移除。`diff: none` 仅表示展示树当前没有变化。若仍在加载或播放动画，等待后重新观察预期状态。

JSON 比较完整树。按引用查看 `added` 和 `changed`，用 `removed` 查离开的编号。变更只列变化的顶层字段，清除字段用 `null`。`parent` 为父引用，根为 `null`，`index` 从 0 开始。屏幕信息变化时附带 `screen`。`full` 和 `diff` 都可用 `snapshotId` 和 `snapshotPath` 核对同次采集的完整记录。

## 全局参数与环境变量

| 参数 | 环境变量 | 默认值 | 适用命令 | 说明 |
| --- | --- | --- | --- | --- |
| `-d, --device <id>` | `MUSE_DEVICE` | — | `apps`、`lock`、`unlock`、`tree`、`locate`、`eval`、`key`、`doubletap`、`longpress`、`swipe`、`drag`、`find`、`tap` | 选择设备，持锁时须与锁绑定的设备一致（设备标识） |
| `-a, --app <appId>[:<pid>]` | `MUSE_APP` | — | `tree`、`locate`、`eval`、`key`、`doubletap`、`longpress`、`swipe`、`drag`、`find`、`tap` | 选择应用，多进程时指定 PID。也可使用 muse apps 返回的完整目标（应用标识和可选的进程号） |
| `-l, --lock <lockId>` | `MUSE_LOCK` | — | `unlock`、`tree`、`locate`、`eval`、`key`、`doubletap`、`longpress`、`swipe`、`drag`、`find`、`tap` | 复用本次任务持有的设备锁（设备锁标识） |
| `--timeout <duration>` | — | `10s` | 全部 | 单次调用超时（正整数，后接单位 `ms`、`s`、`m`、`h`，最多 `2147483647ms`） |
| `--pretty` | — | 关闭 | 全部 | 缩进 JSON，保留原输出格式 |
| `-h, --help` | — | 关闭 | 全部 | 查看全部命令用法，无需补齐执行参数 |
| `-v, --version` | — | 关闭 | 全部 | 查看 CLI、守护进程和协议版本，优先于帮助 |

## 输出与退出码

成功的 JSON 信封包含 `ok`、`command`、`data`、`meta`。所有命令失败时均返回 JSON，包含 `ok`、`command`、`error`、`meta`。

错误对象含 `code`、`message`，可选的 `error.data` 提供额外信息。`meta.schema` 为 `muse.v1`，`meta.ms` 为本次调用耗时（毫秒）。

| 退出码 | 错误码 |
| --- | --- |
| 0 | 成功 |
| 1 | `EVAL_FAILED`、`INTERNAL` |
| 2 | `COMPILE_ERROR`、`INVALID_ARGS`、`AMBIGUOUS` |
| 3 | `NOT_FOUND`、`STALE_REF`、`OFFSCREEN`、`NOT_HITTABLE` |
| 4 | `LOCK_REQUIRED`、`DEVICE_BUSY` |
| 5 | `ASSERTION_FAILED` |
| 6 | `UNSUPPORTED`、`PROTOCOL_MISMATCH` |
| 7 | `TIMEOUT` |
| 8 | `APP_NOT_FOREGROUND`、`DISCONNECTED` |
| 9 | `TAP_MISSED`、`NOT_DELIVERED` |

## 命令索引

- [find](references/find.md) 在当前界面的完整树中搜索控件。
- [tap](references/tap.md) 按控件引用或全屏坐标点击一次。
