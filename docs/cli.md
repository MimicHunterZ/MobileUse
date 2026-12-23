# `muse` CLI

用 `muse --help` 查看当前版本支持的命令和参数。仓库构建与示例操作见[本地开发与示例验证](development.md)。

## 版本与连接

`muse --version` 的 `data.protocol` 是工具包使用的 RPC 版本。`muse daemon status` 显示正在运行的守护进程信息。`meta.schema` 标识 CLI 输出格式，两者独立演进。

更新协议前，用原版 `muse daemon stop` 停止旧守护进程。同步更新 CLI、守护进程和应用内 SDK，重新构建并启动 Debug 应用。版本不一致会导致 `PROTOCOL_MISMATCH` 或 SDK 握手被拒绝。重启后重新获取设备锁和引用。

## 1. 选择命令

| 目标 | 命令 | 使用条件 |
|---|---|---|
| 查看环境 | `devices`、`apps`、`locks` | `devices` 列设备和锁状态，`apps` 扫描 SDK 进程，`locks` 查看持有者备注和剩余时间 |
| 独占设备 | `lock [--ttl 10m] [--note <text>]`、`unlock` | 保存 `data.lockId`。普通解锁传入原锁，`unlock --force` 按设备强制解锁，会中断持有者的操作 |
| 读取当前界面 | [tree](commands/tree.md)、[find](#搜索控件) | 持锁并选定前台应用。每次查询都重新采集 |
| 定位或调试 | [locate](commands/locate.md)、[eval](commands/eval.md) | 持锁并选定应用。定位要求前台，求值的前台和线程要求见[对象与线程](commands/eval.md#对象与线程) |
| 发送输入 | [tap](commands/tap.md)、[doubletap](commands/doubletap.md)、[longpress](commands/longpress.md)、[swipe](commands/swipe.md)、[drag](commands/drag.md)、[key](commands/key.md) | 必须持锁。使用引用或限定应用时检查目标进程和前台状态 |
| 管理守护进程 | `daemon status`、`daemon stop` | 未运行时状态为 `running: false`，后续设备命令按需启动 |

## 2. 全局参数与环境变量

| 参数 | 环境变量 | 说明 |
|---|---|---|
| `-d, --device <id>` | `MUSE_DEVICE` | `apps` 省略时扫描所有设备。申请锁时若仅一台在线可省略。持锁命令从锁确定设备，显式指定且冲突时返回 `INVALID_ARGS` |
| `-a, --app <appId>[:<pid>]` | `MUSE_APP` | 指定目标应用进程，命令行参数优先。也可使用 `muse apps` 列出的完整目标 |
| `-l, --lock <lockId>` | `MUSE_LOCK` | `tree`、`find`、`locate`、`eval`、所有输入命令及普通 `unlock` 必填。锁绑定整台设备 |
| `--timeout <dur>` | | 单条命令超时；默认 `10s` |
| `--pretty` | | JSON 缩进输出 |

Agent 可在 `lock` 后执行 `export MUSE_LOCK=<id>`，后续命令自动沿用。[设备锁与命令调度](architecture.md#4-设备锁与命令调度)说明续期和取消规则。锁自然到期不打断已开始的命令，后续命令需重新获取锁。

`tree`、`find`、`locate`、`eval` 和按引用输入要求目标设备上有唯一匹配的[已连接应用](../GLOSSARY.md#应用会话)。只有一个已连接进程时可省略应用。多个已连接进程时须通过 `--app` 或 `MUSE_APP` 选择应用，同一应用有多个已连接进程时使用 `<appId>:<pid>`。多个匹配返回 `AMBIGUOUS`，找不到目标返回 `NOT_FOUND`。前台状态单独检查，不用于消除歧义。未指定应用的坐标输入、从屏幕中心开始的滑动和按键直接操作设备。

## 3. 统一格式

| 概念 | 格式 | 示例 |
|---|---|---|
| 节点引用 | `@<ref>`：SDK 连接内指向原控件或页面的编号 | `@12` |
| 坐标 | `x,y`（全屏截图物理像素，以当前屏幕左上角为原点） | `540,1200` |
| 查询定位 | 在 `find` 中组合文本、类名和标识，选择结果里的引用 | `muse find 登录 --exact` |
| 超时与锁期限 | `--timeout`、`--ttl` 使用带单位的时长 | `500ms`、`5s`、`10m` |
| 手势时长与双击间隔 | `--duration`、`--interval` 使用正整数毫秒，不带后缀 | `--duration 800`、`--interval 100` |

节点生命周期、快照文件保留和 `tree` 输出格式详见 [tree 命令契约](commands/tree.md)；文本展示与字段来源见[节点文本与元数据](architecture/tree-compression.md#现有-yaml-和-json)和[字段来源](architecture/ui-snapshot.md#字段来源)。

## 4. 查询与输入

### 搜索控件

```sh
muse find [text] [--class C] [--id ID] [--exact]
```

至少传一个筛选条件。命中结果须满足全部条件，`data.matches` 返回所有匹配，包括被展示压缩折叠的节点。

| 条件 | 匹配方式 |
|---|---|
| `text` | 在 `text`、`hint`、`label`、`value` 中匹配任一字段。默认不区分大小写的子串，`--exact` 改为区分大小写的全等匹配 |
| `--class` | 简短或完整类名全等 |
| `--id` | `testId` 全等 |

例如只展开当前界面上唯一匹配的控件。以下命令沿用已设置的 `MUSE_LOCK` 和 `MUSE_APP`。

```sh
ref=$(muse find --id input_user | jq -er '.data.matches | select(length == 1) | .[0].ref') &&
  muse tree "$ref" --full --format json
```

`tree @ref` 会重新查询。核对搜索时的界面应直接读取这次 `find` 返回的 `data.snapshotPath`。按引用操作前会复核原控件，列表复用时仍需确认业务内容。页面引用可展开，手势需要控件引用。

### 输入结果

默认文本显示发送结果，已绑定应用且支持采集时还会报告界面变化。脚本使用 `--format json` 读取[输入回执和界面差异](commands/input-result.md)。`sent` 后观察失败时先核对界面，避免重发。

### 输入失败回执

`tap`、`doubletap`、`longpress`、`swipe`、`drag` 和 `key` 失败时，CLI 在 `error.data` 中报告[输入发送状态与释放状态](../GLOSSARY.md#ui-操作)。输入请求写入连接后，设备仍可能尚未收到输入。

| 失败时机 | 错误码 | 回执 |
|---|---|---|
| 写入输入请求前，包括参数、握手或编码失败 | 保留原错误码 | `delivery=not_sent` |
| 写入后在本地超时或断连 | `TIMEOUT` 或 `DISCONNECTED` | `delivery=unknown`、`release=unknown` |
| 收到 `mused` 的有效输入错误回执 | 保留远端错误码 | 原样保留回执及附加信息 |
| 输入错误响应缺少回执、回执字段冲突或成功响应与请求不匹配 | `PROTOCOL_MISMATCH` | `delivery=unknown`、`release=unknown` |

## 5. 输出与退出码

`tree` 和 [UI 输入命令](commands/input-result.md)成功时默认输出紧凑文本，指定 `--format json` 可读取 JSON 信封。其他命令成功及所有命令失败均返回 `{ok, command, data|error, meta}` JSON 信封。`muse tree --format yaml` 返回裸 YAML（示例与差异见 [tree 命令契约](commands/tree.md#4-输出格式)）。

以下 `muse find --class EditText` 响应来自 [Android 设备报告 B09](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#B09)，快照路径按当前目录结构展示。命中节点的父节点 `@1035` 在压缩树中已折叠，可用 `muse tree @1035 --full` 展开。

`find` 分开列出文本类字段，省略未设置的字段。`visibility` 采用 `offscreen(below)`、`blocked? by @47 (DecorView)` 等写法，正常可见时省略。仅禁用节点返回 `disabled: true`。

```json
{
  "ok": true,
  "command": "find",
  "data": {
    "snapshotId": "snap_53",
    "snapshotPath": "/Users/demo/.mobileuse/artifacts/emulator-5554/io.github.mimichunterz.mobileuse.demo/tree-1797133150522-3c2daf33-a3ca-4e40-9405-c09d1d0cac0a.json",
    "matches": [
      {"ref": "@1036", "className": "EditText", "hint": "可编辑", "actions": ["click", "longClick", "setText"], "parent": "@1035"},
      {"ref": "@1037", "className": "EditText", "hint": "只读", "actions": ["click", "longClick"], "parent": "@1035"},
      {"ref": "@1038", "className": "EditText", "hint": "禁用", "disabled": true, "actions": [], "parent": "@1035"}
    ]
  },
  "meta": {"schema": "muse.v1", "ms": 18}
}
```

退出码 5、9 为预留映射。当前输入命令报告发送情况，应用实际接收情况需通过界面或回调核实。

| 退出码 | 错误码 |
|---|---|
| 0 | 成功 |
| 2 | `INVALID_ARGS`、`AMBIGUOUS`、`COMPILE_ERROR` |
| 3 | `NOT_FOUND`（设备、App、节点或 Flutter 采集通道未就绪）、`STALE_REF`、`OFFSCREEN`、`NOT_HITTABLE` |
| 4 | `LOCK_REQUIRED`、`DEVICE_BUSY` |
| 5 | `ASSERTION_FAILED` |
| 6 | `UNSUPPORTED`、`PROTOCOL_MISMATCH` |
| 7 | `TIMEOUT` |
| 8 | `APP_NOT_FOREGROUND`、`DISCONNECTED` |
| 9 | `TAP_MISSED`、`NOT_DELIVERED` |
| 1 | `EVAL_FAILED`、`INTERNAL`（及其他未映射错误） |
