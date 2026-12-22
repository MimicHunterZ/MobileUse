# `muse` CLI 规范

> 当前可用命令见[已实现命令](#已实现命令)。已支持 Android 与 iOS 模拟器上的[点击](commands/tap.md)、[双击](commands/doubletap.md)、[长按](commands/longpress.md)、[滑动](commands/swipe.md)、[拖动](commands/drag.md)和[设备按键](commands/key.md)，其余[基础 UI 操作](#基础-ui-操作设计)进度见 [#39](https://github.com/MimicHunterZ/MobileUse/issues/39)。

## 1. 命名原则

1. **常用英文动词**：`tap`、`type`、`screenshot`、`install`，不自造缩写。
2. **扁平命令面**：一级动词直接作为命令；仅 `daemon` 保留子命令分组。
3. **复数名词表示列表**：`devices`、`apps`、`locks`。
4. **全局统一格式**：节点引用和坐标使用统一写法，手势持续时间与命令超时分别指定。

## 2. 全局参数与环境变量

| 参数 | 环境变量 | 说明 |
|---|---|---|
| `-d, --device <id>` | `MUSE_DEVICE` | 目标设备；仅一台在线或已携带 `--lock` / `MUSE_LOCK` 时可省略（同时指定且冲突时返回 `INVALID_ARGS`） |
| `-a, --app <appId>[:<pid>]` | `MUSE_APP` | 指定目标应用进程，命令行参数优先。也可使用 `muse apps` 列出的完整目标 |
| `-l, --lock <lockId>` | `MUSE_LOCK` | `tree`、`find`、`locate`、`eval`、所有输入命令及普通 `unlock` 必填。锁绑定整台设备 |
| `--timeout <dur>` | | 单条命令超时；默认 `10s`（规划扩展：`install` 默认 `120s`，`assert --wait` 不低于 wait 时长，`logs -f` 无超时） |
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

## 4. 命令

### 已实现命令

| 命令 | 说明 |
|---|---|
| `muse --version` / `muse --help` | 输出 CLI / `mused` / 协议版本，或当前已实现命令列表 |
| `muse daemon status` | 查询 `mused` 运行状态、版本与已连接设备数（未运行返回 `running: false`） |
| `muse daemon stop` | 停止 `mused`（后续命令按需自动拉起） |
| `muse devices` | 列出设备：`id`、平台、型号、系统版本、锁状态（macOS 同时列出 Android 与已启动的 iOS 模拟器 UDID；仅用 iOS 模拟器时无需 adb） |
| `muse apps` | 扫描并列出已连接应用及其目标、设备、平台、应用标识、PID、前台状态 `foreground` 与声明模块 |
| `muse lock [--ttl 10m] [--note <text>]` | 锁定目标设备并返回 `lockId`，无需扫描应用 |
| `muse unlock [--force]` | 释放指定锁，`--force` 按设备强制解锁。两者都会取消该锁下的应用发现等待、源码定位、原生代码执行等待和输入。`tree`、`find` 已发出的采集请求继续执行，输入期间的采集见[设备锁与命令调度](architecture.md#4-设备锁与命令调度) |
| `muse locks` | 列出所有设备的锁状态、持有者备注、获取时间与剩余时间 |
| `muse tree [@ref] [--full] [--depth N] [--format yaml\|json\|text]` | 查询当前界面或 `@ref` 的当前子树；默认输出紧凑文本，参数、格式与错误见 [tree 命令契约](commands/tree.md) 与[单次快照压缩](architecture/tree-compression.md) |
| `muse eval [@ref\|handle] <code\|--file path>` | 在 Android 或 iOS 模拟器 Debug 应用内[执行 Kotlin、Swift 或 Flutter Dart 片段](commands/eval.md)。支持 `--runtime`、`--library`、`--thread`，省略目标无需采集树 |
| `muse locate @ref` | 查询 Android 或 iOS 模拟器前台应用的调用位置、布局声明或创建栈候选，支持 Flutter。结果标明采集时保存或按原对象查询，详见[源码定位](commands/locate.md) |
| `muse find [text] [--class C] [--id ID] [--exact]` | 每次采集当前界面，在**完整树**上搜索（含被压缩节点）；至少传一个条件，多条件为 AND：`text` 默认不区分大小写子串匹配 `text` / `hint` / `label` / `value`（`--exact` 改为全等），`--class` 全等匹配简短或完整类名，`--id` 全等匹配 `testId`，命中全部返回 |
| `muse tap <@ref\|x,y>` | [点击一次](commands/tap.md)，Android 和 iOS 模拟器支持全屏坐标，引用支持 Android View、Compose、iOS UIKit、SwiftUI 和两端的 Flutter。必须持有设备锁 |
| `muse doubletap <@ref\|x,y> [--interval N]` | [双击](commands/doubletap.md)，默认间隔 100 毫秒。目标、设备锁与选点规则同 `tap` |
| `muse longpress <@ref\|x,y> [--duration N]` | [长按一次](commands/longpress.md)，默认 1000 毫秒。目标、设备锁与选点规则同 `tap` |
| `muse swipe [@ref\|x,y] <方向> [--distance N] [--duration N]` | [沿手指方向滑动](commands/swipe.md)，默认从屏幕中心滑动半屏，持续 300 毫秒 |
| `muse swipe x1,y1 x2,y2 [--duration N]` | 连接两个全屏坐标，支持斜线，需持有设备锁 |
| `muse drag <起点> <终点> [--hold N] [--duration N] [--pause N]` | [拖动一次](commands/drag.md)，起止均可传引用或坐标，默认立即移动 300 毫秒，到达后抬起 |
| `muse drag <起点> <方向> [--distance N] [--hold N] [--duration N] [--pause N]` | 拖动指定像素或屏幕比例，允许移出起点节点 |
| `muse key <name>` | [发送一次设备按键](commands/key.md)，支持 `HOME`、`ENTER`、`DELETE`（退格）和 `BACK`（仅 Android） |

### 输入失败回执

`tap`、`doubletap`、`longpress`、`swipe`、`drag` 和 `key` 失败时，CLI 在 `error.data` 中报告[输入发送状态与释放状态](../GLOSSARY.md#ui-操作)。输入请求写入连接后，设备仍可能尚未收到输入。

| 失败时机 | 错误码 | 回执 |
|---|---|---|
| 写入输入请求前，包括参数、握手或编码失败 | 保留原错误码 | `delivery=not_sent` |
| 写入后在本地超时或断连 | `TIMEOUT` 或 `DISCONNECTED` | `delivery=unknown`、`release=unknown` |
| 收到 `mused` 的有效输入错误回执 | 保留远端错误码 | 原样保留回执及附加信息 |
| 输入错误响应缺少回执、回执字段冲突或成功响应与请求不匹配 | `PROTOCOL_MISMATCH` | `delivery=unknown`、`release=unknown` |

### 基础 UI 操作设计

Android 与 iOS 模拟器已实现 `tap`、`doubletap`、`longpress`、`swipe`、`drag` 和 `key`。引用操作按 [ADR 0017](adr/0017-session-node-references.md) 重新查询目标。下表列出手势的可选观测设计，当前尚未接入 `--trace`。详见[操作架构](architecture/ui-input.md)。

| 规划语法 | 行为 |
|---|---|
| `muse tap <目标> [--trace]` | 点击一次。 |
| `muse doubletap <目标> [--interval N] [--trace]` | 在同一位置点击两次，默认间隔 100 毫秒。 |
| `muse longpress <目标> [--duration N] [--trace]` | 长按，默认 1000 毫秒。 |
| `muse swipe [目标] <方向> [--distance N] [--duration N] [--trace]` | 按手指移动方向滑动，方向为 `up`、`down`、`left`、`right`，默认 300 毫秒。 |
| `muse swipe <x1,y1> <x2,y2> [--duration N] [--trace]` | 按给定起止坐标滑动，默认 300 毫秒。不能再指定方向或距离。 |
| `muse drag <起点> <终点或方向> [--distance N] [--hold N] [--duration N] [--pause N] [--trace]` | 方向拖动可指定距离。 |

**目标。** 使用 UI 节点引用（如 `@12`）或全屏坐标（如 `540,1200`）。页面引用和搜索参数 `--find`、`--id`、`--class`、`--exact` 不能直接传给操作命令。所有操作要求设备锁。按引用操作还需唯一确定 App 和 SDK 会话。坐标、无目标滑动和按键可仅指定设备锁，显式指定应用时仍核对前台归属。

**定位**由 SDK 在手势开始前确认原控件并返回当前几何。`mused` 复核设备锁、连接、前台和屏幕参数，结合可取得的系统占用区统一选点。拖动两端共用一次查询。显式坐标保持原位置。

**距离。** `drag` 从指定起点出发，比例按屏幕轴长计算。`swipe` 省略起点时从屏幕中心滑动，指定坐标时保持原起点，指定节点时在当前可用区域内安排轨迹。`--distance` 默认 0.5。大于 0 且小于 1 的小数表示屏幕或节点可用区域沿该轴的比例，正整数表示 px。显式轨迹无法满足时返回 `INVALID_ARGS`，不静默缩短。

**连续操作**复用仍存活的目标引用。`tree @ref` 和 `find` 每次重读界面。查询和设备输入之间仍有时间差，同一控件也可能已显示其他业务内容。断连和重启规则见[引用与文件](commands/tree.md#2-引用与文件)。

**返回结果**默认采用紧凑文本，脚本用 `--format json` 获取完整回执。六个命令共用[发送回执和操作后的界面变化规则](commands/input-result.md)。

| 接收证据 | 结果含义 |
|---|---|
| 能将接收者唯一关联到快照节点 | `hit` 为该引用，`inferred=false`。 |
| 仅能从位置或语义推断候选 | `hit` 为推断引用，`inferred=true`。 |
| 确认 App 收到但无法唯一确定控件 | `hit=null`，不强选一个接收者。 |
| 缺少观测能力或观测中断 | 明确报告证据缺失，保留发送状态。 |

`--trace` 展开同一次手势的选点依据、实际发送位置及观测到的按下、取消、接管、同时接收和结束事件。它不会重新发送手势或启动业务断点。业务效果需另行核对。

**引用错误**包括页面引用 `INVALID_ARGS`、未分配编号 `NOT_FOUND`、失效引用 `STALE_REF`、暂时无法确认 `NOT_HITTABLE`、候选歧义 `AMBIGUOUS` 和关联证据冲突 `PROTOCOL_MISMATCH`。

**触摸错误。** 完全位于视口外返回 `OFFSCREEN`，确认系统或窗口限制排空有效区域返回 `NOT_HITTABLE`，缺少可信定位依据返回 `UNSUPPORTED`。同一窗口的普通控件完全覆盖时，按[点击规则](commands/tap.md)在原有效区域发送所请求的手势。后续观测仅在确认无关的独立控件接收且目标动作未收到时返回 `TAP_MISSED`，不能只比较接收者与引用。注入完成且完整观测确认目标 App 未收到时返回 `NOT_DELIVERED`。证据缺失本身不触发这两种错误。

### 其他规划命令

| 类别 | 命令 | 契约要点与追踪 |
|---|---|---|
| 环境 | `muse doctor` | 检查 adb、Xcode 工具、WDA 等本机依赖 |
| 观察 | `muse inspect <@ref\|handle>` | 按节点引用或对象句柄检查实时属性、类型和成员。按节点补充 [View](https://github.com/MimicHunterZ/MobileUse/issues/6) 和 [Compose](https://github.com/MimicHunterZ/MobileUse/issues/7) 等框架信息。当前节点的几何与状态也可用 `tree @ref --full --depth 1 --format json` 查看 |
| 观察 | `muse screenshot [-o file]` | 全屏截图并返回文件路径。默认写入 `$MUSE_HOME/artifacts/`，由 `mused` 滚动清理。Android `FLAG_SECURE` 页面返回明确错误 |
| 校验 | `muse assert <@ref\|--find T> [--exists\|--gone] [--text T] [--enabled] [--checked] [--visible] [--wait 5s]` | 多条件 AND 断言；`--gone` 以目标不存在通过；`--wait` 轮询直到成立 |
| 校验 | `muse diff` | 独立的界面比较命令待设计。现有输入回执已支持[操作后比较](commands/input-result.md#操作后的界面) |
| 交互 | `muse type <text> [@ref] [--append] [--submit]` | 后续单独设计 SDK 语义输入，默认替换，支持追加和提交。指定节点时先聚焦，省略目标时使用当前焦点。 |
| 深入 | `locate` 后续范围 | 页面归属、Android 代码创建点及可选的历史修改调用栈（[#35](https://github.com/MimicHunterZ/MobileUse/issues/35)） |
| 深入 | 动态日志断点（命令待定） | `mused` 托管自动放行断点（[ADR 0009](adr/0009-mused-managed-native-debugging.md)、[#36](https://github.com/MimicHunterZ/MobileUse/issues/36)） |
| 深入 | `muse call <module.method> [json]` | 直接调用 SDK 模块方法（[#35](https://github.com/MimicHunterZ/MobileUse/issues/35)） |
| 设备 | `muse install <apk\|ipa\|app>` | 安装应用 |
| 设备 | `muse open <appId> [--restart]` | 启动应用，`--restart` 先结束再启动 |
| 设备 | `muse pull <path> [-o dir]` | 从目标 App 沙盒拉取文件，`<path>` 相对于沙盒根目录 |
| 设备 | `muse logs [-f] [--since 1m] [--grep T]` | 读取设备日志，`-a/--app` 按 App 过滤。`-f` 持续输出 NDJSON，不阻塞同锁下的其他命令。iOS 模拟器原生支持实时流，iOS 17+ 真机依赖可选日志后端 |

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

以下退出码同时列出已分配给规划命令的错误。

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

## 6. 典型流程

```bash
muse devices
export MUSE_LOCK=$(muse lock --note "agent-A: 登录流程" | jq -r .data.lockId)
muse tree --depth 4
ref=$(muse find --id input_user | jq -er '.data.matches[0].ref') &&
  muse tree "$ref" --full --format json
muse unlock
```
