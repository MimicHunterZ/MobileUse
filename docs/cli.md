# `muse` CLI 规范

> 当前支持守护进程管理、Android 设备与 iOS 模拟器上的应用发现和设备锁。`tree` 和 `find` 可用于 Android 应用及 iOS 模拟器上的 UIKit、[SwiftUI 和混排页面](architecture/ui-snapshot.md#swiftui)。本文同时保留后续命令的接口设计，进度见[开发计划](plan.md)。

## 1. 命名原则

1. **用 Agent 最可能猜到的常见英文词**：`tap`、`type`、`screenshot`、`install`，不自造缩写。
2. **扁平**：一级动词直接是命令，不做 `muse ui tree` 这样的多层嵌套；只有 `daemon` 一个分组。
3. **名词复数 = 列表**：`devices`、`apps`、`locks`。
4. **同一概念全局只有一种写法**：节点引用、坐标、时长在所有命令里格式一致。

## 2. 全局参数与环境变量

| 参数 | 环境变量 | 说明 |
|---|---|---|
| `-d, --device <id>` | `MUSE_DEVICE` | 目标设备；只有一台或已携带 `--lock` / `MUSE_LOCK` 时可省略（同时指定且冲突时返回 `INVALID_ARGS`） |
| `-a, --app <appId>` | `MUSE_APP` | 目标 App；设备上只有一个接入 SDK 的 App 时可省略 |
| `-l, --lock <lockId>` | `MUSE_LOCK` | 持有的锁；触达设备的命令必填 |
| `--timeout <dur>` | | 单条命令超时；常规默认 `10s`，`install` 默认 `120s`，`assert --wait` 自动不低于 wait 时长，`logs -f` 无超时 |
| `--pretty` | | JSON 缩进输出 |

Agent 推荐用法：`lock` 之后 `export MUSE_LOCK=<id>`，后续命令都不用再写。

## 3. 统一格式

| 概念 | 格式 | 示例 |
|---|---|---|
| 节点引用 | `@<ref>`：节点的短编号（主路径，见下） | `@12` |
| 坐标 | `x,y`（与全屏 `screenshot` 对齐的物理像素；仅作为节点树缺失时的兜底） | `540,1200` |
| 查询定位 | `--find <text>`（可配合 `--class` / `--id`） | `--find 登录 --class Button` |
| 时长 | 数字加单位 | `500ms`、`5s`、`10m` |

规划中的交互命令支持 `@ref`、`x,y` 和 `--find`。`--find` 命中多个时返回 `AMBIGUOUS`，并在 `data` 中列出候选节点。

**节点引用**。无引用的 `tree` 刷新快照，请求 SDK 前作废旧引用。`tree @ref` 和 `find` 读取同一份完整树。没有快照时 `find` 会先采集。使用 `snapshotPath` 查看完整 JSON。文件保留、错误码和示例见 [tree 命令契约](commands/tree.md)。

**节点文本**。展示规则见[节点文本与元数据](architecture/tree-compression.md#现有-yaml-和-json)，框架差异见[字段来源](architecture/ui-snapshot.md#字段来源)。

## 4. 命令

### 守护进程与环境

| 命令 | 说明 |
|---|---|
| `muse daemon status` | `mused` 状态、版本、已连接设备数 |
| `muse daemon stop` | 停止 `mused`（下次任意命令会自动拉起） |
| （规划）`muse doctor` | 检查 adb、Xcode 工具、WDA 等依赖 |

### 发现

| 命令 | 说明 |
|---|---|
| `muse devices` | 设备列表：id、平台、型号、系统版本、锁状态 |
| `muse apps` | 已连接的应用及其目标、设备、平台、应用标识、PID 和支持的模块 |

在 macOS 上，`muse devices` 同时列出 Android 设备和已启动的 iOS 模拟器。iOS 的 `id` 是模拟器 UDID。多台设备在线时，用 `muse lock -d <id>` 选择设备。仅使用 iOS 模拟器时无需安装 adb。

### 锁

| 命令 | 说明 |
|---|---|
| `muse lock [--ttl 10m] [--note <text>]` | 锁定目标设备，返回 `lockId` |
| `muse unlock [--force]` | 释放当前锁；`--force` 强制释放目标设备的残留锁（如原 Agent 异常退出） |
| `muse locks` | 所有设备的锁：持有者备注、获取时间、剩余时间 |

### 看

| 命令 | 说明 |
|---|---|
| `muse tree [@ref] [--full] [--depth N] [--format yaml\|json\|text]` | 节点树快照；无 `@ref` 时采集全新冻结快照，给出 `@ref` 时直接从当前完整快照缓存展开该子树。默认压缩并输出**紧凑文本**（含 `snapshotId`、`snapshotPath`，用简短类名 + `@ref`，不输出坐标），`--format yaml` 输出裸 YAML，`--format json` 输出统一 JSON 信封，`--full` 不压缩；详见[命令契约](commands/tree.md)和[单次快照压缩](architecture/tree-compression.md) |
| `muse find [text] [--class C] [--id ID] [--exact]` | 在当前快照的**完整树**上搜索，压缩掉的节点也能搜到；至少提供一个条件，多个条件为 AND。`text` 匹配 `text` / `hint` / `label` / `value`，默认不区分大小写的子串匹配，`--exact` 改为全等；`--class` 全等匹配简短或完整类名；`--id` 全等匹配 `testId`。直接查 `mused` 当前快照缓存（仅尚无快照时首次自动拍一份），命中多个全部返回，输出格式见 §5 |
| （规划）`muse props <@ref>` | 节点的完整属性（不压缩，含统一像素坐标 `bounds` 与各 Provider 的扩展属性） |
| （规划）`muse screenshot [-o file]` | 全屏截图；默认落盘到 `~/.mobileuse/artifacts/`（由 `mused` 滚动清理）并返回文件路径；Android `FLAG_SECURE` 页面返回明确错误 |

### 验（规划）

| 命令 | 说明 |
|---|---|
| `muse assert <@ref\|--find T> [--exists\|--gone] [--text T] [--enabled] [--checked] [--visible] [--wait 5s]` | 断言节点状态（多条件为 AND 关系）；`--gone` 时目标不存在即通过；`--wait` 表示在时限内轮询直到成立 |
| `muse diff`（M2 待设计） | 比较界面变化，基线来源和参数待定 |

### 动（规划）

| 命令 | 说明 |
|---|---|
| `muse tap <@ref\|x,y\|--find T>` | 点击（主路径用 `@ref` / `--find`，`x,y` 仅兜底） |
| `muse longpress <@ref\|x,y\|--find T> [--duration 1s]` | 长按 |
| `muse swipe [@ref\|x,y\|--find T] <up\|down\|left\|right\|x,y> [--distance N]` | 滑动；省略起点时从屏幕中心滑动，从节点出发时在节点内滑动；`--distance` 支持像素（如 `400`）或屏幕/容器比例（如 `0.6`，默认 `0.5`） |
| `muse type <text> [@ref\|--find T] [--append] [--submit]` | 输入文本；带目标时先聚焦再走 SDK 语义写入（默认替换，支持中文）；无目标时优先写当前焦点节点，不在 App 内再退回设备输入；`--submit` 输入后提交/回车 |
| `muse key <name>` | 按系统键。通用：`HOME`、`ENTER`、`DELETE`、`VOLUME_UP`、`VOLUME_DOWN`；仅 Android：`BACK`、`APP_SWITCH`。不支持的键返回 `UNSUPPORTED` |

交互类命令的共同行为：

- 除 `type` 优先走 SDK 语义输入外，其余全部通过设备级真实手势注入（Android `adb`、iOS 真机 `WDA`、iOS 模拟器优先无 WDA 的轻量 HID 注入），不做预判拦截。
- 按节点点击/滑动时命中 SDK 算出的可点位置 `tapPoint`，不固定点中心；节点部分被遮挡时，点露出来的部分。
- 结果带 `via`（`adb` / `simhid` / `wda` / `sdk`）和实际接收者 `hit`（`type` 报告实际接收输入的焦点节点）。没命中目标时返回 `TAP_MISSED`；App 没收到触摸（被系统弹窗等拦住）时返回 `NOT_DELIVERED`；节点在屏幕外时返回 `OFFSCREEN`（不执行）。

### 深入（规划）

| 命令 | 说明 |
|---|---|
| `muse locate <@ref>` | 源码定位：页面归属、组件创建点及可选的历史修改调用栈（见 [#35](https://github.com/MimicHunterZ/MobileUse/issues/35)） |
| 原生对象探针与动态日志断点（命令面待定） | 替代原 `muse eval`（已按 [ADR 0008](adr/0008-drop-embedded-js-engine.md) 放弃内嵌 JS 引擎），分别承接在线对象查改（见 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34)）与 `mused` 托管的自动放行断点（见 [ADR 0009](adr/0009-mused-managed-native-debugging.md)、[#36](https://github.com/MimicHunterZ/MobileUse/issues/36)） |
| `muse call <module.method> [json]` | 直接调用 SDK 模块方法，用于新能力或调试 |

### 设备（规划）

| 命令 | 说明 |
|---|---|
| `muse install <apk\|ipa\|app>` | 安装 |
| `muse open <appId> [--restart]` | 启动 App；`--restart` 先结束再启动 |
| `muse pull <path> [-o dir]` | 从目标 App 的沙盒拉取文件（`<path>` 为相对 App 沙盒根目录的相对路径） |
| `muse logs [-f] [--since 1m] [--grep T]` | 设备或 App 日志（传 `-a/--app` 时按目标 App 过滤）；`-f` 以 NDJSON 持续输出，且不阻塞同锁下的其他命令（iOS 模拟器原生支持，iOS 17+ 真机实时流依赖可选日志后端） |

## 5. 输出与退出码

常规命令成功时及所有命令失败时使用 JSON 信封，错误码位于 `error.code`。`muse tree` 成功时默认输出[紧凑文本](architecture/tree-compression.md#紧凑文本)，省略坐标和 App 信息。解析 YAML 的调用方请显式传入 `--format yaml`。`--format json` 输出 JSON 信封。

以下 `tree` 和 `find` 示例取自 [Android 设备报告 B09](../e2e/mobileuse-android-demo-review.html#B09) 的同一份快照，路径以示例用户目录表示。执行 `muse tree --format yaml` 得到以下压缩树。

```yaml
snapshotId: snap_53
snapshotPath: /Users/demo/.mobileuse/artifacts/tree-1797133150522-3c2daf33-a3ca-4e40-9405-c09d1d0cac0a.json
pages:
  - CaseScenarioActivity @1044 [root=@1027]
tree:
  - DecorView @1027 [+4 folded, +1 hidden]:
      - Button @1032 [click]: "返回目录"
      - TextView @1033: "B09  自定义控件与只读输入"
      - ScrollView @1034 [+1 folded]:
          - EditText @1036 [hint="可编辑", click, longClick, setText]
          - EditText @1037 [hint="只读", click, longClick]
          - EditText @1038 [hint="禁用", disabled]
          - AccessibleEditor @1039 [setText]: "自定义输入"
          - PartialSelection @1040: "部分勾选"
          - CheckedTextView @1041 [unchecked, click]: "备用通知"
      - TextView @1042: "预期：识别自定义输入与勾选状态，只读和禁用字段无 setText。"
```

随后执行 `muse find --class EditText`，返回的 `data` 包含三个输入框。只有可编辑的输入框提供 `setText`。三个输入框的父节点 `@1035` 在压缩树中已折叠，仍可通过 `muse tree @1035 --full` 展开。

```json
{
  "snapshotId": "snap_53",
  "snapshotPath": "/Users/demo/.mobileuse/artifacts/tree-1797133150522-3c2daf33-a3ca-4e40-9405-c09d1d0cac0a.json",
  "matches": [
    {"ref": "@1036", "className": "EditText", "hint": "可编辑", "actions": ["click", "longClick", "setText"], "parent": "@1035"},
    {"ref": "@1037", "className": "EditText", "hint": "只读", "actions": ["click", "longClick"], "parent": "@1035"},
    {"ref": "@1038", "className": "EditText", "hint": "禁用", "disabled": true, "actions": [], "parent": "@1035"}
  ]
}
```

- 文本类字段与树一致，分开列出，未设置的字段省略；`disabled: true` 仅在禁用时出现。
- `visibility` 与树中写法一致（`hidden`、`offscreen(below)`、`blocked? by @47 (DecorView)`），正常可见时省略。

规划中的交互与属性命令示例，每行一个响应。

```jsonl
{"ok": true, "command": "tap", "data": {"via": "adb", "hit": "@12"}, "meta": {"schema": "muse.v1", "ms": 132}}
{"ok": false, "command": "tap", "error": {"code": "DEVICE_BUSY", "message": "…", "data": {"note": "agent-A: login test", "since": "…", "expiresIn": "6m"}}}
{"ok": false, "command": "props", "error": {"code": "NOT_FOUND", "message": "…", "data": {"kind": "node", "ref": "@12"}}}
```

| 退出码 | 错误码 |
|---|---|
| 0 | 成功 |
| 2 | `INVALID_ARGS`、`AMBIGUOUS` |
| 3 | `NOT_FOUND`（设备、App、节点或 Flutter 采集通道尚未就绪）、`STALE_REF`、`OFFSCREEN` |
| 4 | `LOCK_REQUIRED`、`DEVICE_BUSY` |
| 5 | `ASSERTION_FAILED` |
| 6 | `UNSUPPORTED`、`PROTOCOL_MISMATCH` |
| 7 | `TIMEOUT` |
| 8 | `APP_NOT_FOREGROUND`、`DISCONNECTED` |
| 9 | `TAP_MISSED`、`NOT_DELIVERED`（手势已执行，但没有落到目标上） |
| 1 | `INTERNAL`（未预期的内部异常） |

## 6. 典型流程

```bash
muse devices
export MUSE_LOCK=$(muse lock --note "agent-A: 登录流程" | jq -r .data.lockId)
muse tree --depth 4
ref=$(muse find --id input_user | jq -er '.data.matches[0].ref') &&
  muse tree "$ref" --full --format json
muse unlock
```
