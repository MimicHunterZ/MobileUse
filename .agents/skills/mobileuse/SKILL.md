---

name: mobileuse
description: 使用 muse 调试已接入 MobileUse 的 Android、iOS 模拟器和 Flutter 应用。适用于检查运行中的界面、按文本或标识定位控件、核对快照及操作目标。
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

## 全局参数与环境变量

| 参数 | 环境变量 | 默认值 | 适用命令 | 说明 |
| --- | --- | --- | --- | --- |
| `-d, --device <id>` | `MUSE_DEVICE` | — | `apps`、`lock`、`unlock`、`tree`、`locate`、`eval`、`key`、`tap`、`doubletap`、`longpress`、`swipe`、`drag`、`find` | 选择设备，持锁时须与锁绑定的设备一致（设备标识） |
| `-a, --app <appId>[:<pid>]` | `MUSE_APP` | — | `tree`、`locate`、`eval`、`key`、`tap`、`doubletap`、`longpress`、`swipe`、`drag`、`find` | 选择应用，多进程时指定 PID。也可使用 muse apps 返回的完整目标（应用标识和可选的进程号） |
| `-l, --lock <lockId>` | `MUSE_LOCK` | — | `unlock`、`tree`、`locate`、`eval`、`key`、`tap`、`doubletap`、`longpress`、`swipe`、`drag`、`find` | 复用本次任务持有的设备锁（设备锁标识） |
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
