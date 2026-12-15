# `muse` CLI 规范

> 本文维护 `muse` 的全局参数、通用格式、已实现命令、规划命令总览与输出/退出码契约；进度跟踪见[开发计划](plan.md)。

## 1. 命名原则

1. **常用英文动词**：`tap`、`type`、`screenshot`、`install`，不自造缩写。
2. **扁平命令面**：一级动词直接作为命令；仅 `daemon` 保留子命令分组。
3. **复数名词表示列表**：`devices`、`apps`、`locks`。
4. **全局统一格式**：节点引用、坐标与时长在所有命令中保持一致写法。

## 2. 全局参数与环境变量

| 参数 | 环境变量 | 说明 |
|---|---|---|
| `-d, --device <id>` | `MUSE_DEVICE` | 目标设备；仅一台在线或已携带 `--lock` / `MUSE_LOCK` 时可省略（同时指定且冲突时返回 `INVALID_ARGS`） |
| `-a, --app <appId>` | `MUSE_APP` | 目标 App；设备上只有一个接入 SDK 的 App 时可省略 |
| `-l, --lock <lockId>` | `MUSE_LOCK` | 持有的设备锁；触达设备的命令必填 |
| `--timeout <dur>` | | 单条命令超时；默认 `10s`（规划扩展：`install` 默认 `120s`，`assert --wait` 不低于 wait 时长，`logs -f` 无超时） |
| `--pretty` | | JSON 缩进输出 |

Agent 推荐在 `lock` 后 `export MUSE_LOCK=<id>`，后续命令自动沿用。

## 3. 统一格式

| 概念 | 格式 | 示例 |
|---|---|---|
| 节点引用 | `@<ref>`：当前冻结快照中的节点或页面编号（主路径） | `@12` |
| 坐标 | `x,y`（与全屏截图对齐的物理像素，仅作节点树缺失时的兜底） | `540,1200` |
| 查询定位 | `--find <text>`（可配合 `--class` / `--id`；规划命令命中多个返回 `AMBIGUOUS` 并在 `data` 列出候选） | `--find 登录 --class Button` |
| 时长 | 数字加单位 | `500ms`、`5s`、`10m` |

节点生命周期、快照文件保留和 `tree` 输出格式详见 [tree 命令契约](commands/tree.md)；文本展示与字段来源见[节点文本与元数据](architecture/tree-compression.md#现有-yaml-和-json)和[字段来源](architecture/ui-snapshot.md#字段来源)。

## 4. 命令

### 已实现命令

| 命令 | 说明 |
|---|---|
| `muse --version` / `muse --help` | 输出 CLI / `mused` / 协议版本，或当前已实现命令列表 |
| `muse daemon status` | 查询 `mused` 运行状态、版本与已连接设备数（未运行返回 `running: false`） |
| `muse daemon stop` | 停止 `mused`（后续命令按需自动拉起） |
| `muse devices` | 列出设备：`id`、平台、型号、系统版本、锁状态（macOS 同时列出 Android 与已启动的 iOS 模拟器 UDID；仅用 iOS 模拟器时无需 adb） |
| `muse apps` | 列出已连接应用及其目标、设备、平台、应用标识、PID 与声明模块 |
| `muse lock [--ttl 10m] [--note <text>]` | 锁定目标设备并返回 `lockId` |
| `muse unlock [--force]` | 释放当前锁；`--force` 强制清理目标设备的残留锁 |
| `muse locks` | 列出所有设备的锁状态、持有者备注、获取时间与剩余时间 |
| `muse tree [@ref] [--full] [--depth N] [--format yaml\|json\|text]` | 采集全新冻结快照或从当前快照展开 `@ref` 子树；默认输出紧凑文本，参数、格式与错误见 [tree 命令契约](commands/tree.md) 与[单次快照压缩](architecture/tree-compression.md) |
| `muse find [text] [--class C] [--id ID] [--exact]` | 在当前快照**完整树**上搜索（含被压缩节点，仅尚无快照时自动采集一次）；至少传一个条件，多条件为 AND：`text` 默认不区分大小写子串匹配 `text` / `hint` / `label` / `value`（`--exact` 改为全等），`--class` 全等匹配简短或完整类名，`--id` 全等匹配 `testId`，命中全部返回 |

### 规划中命令

| 类别 | 命令 | 契约要点与追踪 |
|---|---|---|
| 环境 | `muse doctor` | 检查 adb、Xcode 工具、WDA 等本机依赖 |
| 观察 | `muse props <@ref>` | 返回节点完整未压缩属性、物理像素 `bounds` 与 `ext`（[#6](https://github.com/MimicHunterZ/MobileUse/issues/6)、[#8](https://github.com/MimicHunterZ/MobileUse/issues/8)） |
| 观察 | `muse screenshot [-o file]` | 全屏截图并返回文件路径。默认写入 `$MUSE_HOME/artifacts/`，由 `mused` 滚动清理。Android `FLAG_SECURE` 页面返回明确错误 |
| 校验 | `muse assert <@ref\|--find T> [--exists\|--gone] [--text T] [--enabled] [--checked] [--visible] [--wait 5s]` | 多条件 AND 断言；`--gone` 以目标不存在通过；`--wait` 轮询直到成立 |
| 校验 | `muse diff` | 界面变化对比（M2 待设计基线来源与参数） |
| 交互 | `muse tap <@ref\|x,y\|--find T>` | 点击目标（交互命令见 [#11](https://github.com/MimicHunterZ/MobileUse/issues/11)） |
| 交互 | `muse longpress <@ref\|x,y\|--find T> [--duration 1s]` | 长按目标，默认持续 `1s` |
| 交互 | `muse swipe [@ref\|x,y\|--find T] <up\|down\|left\|right\|x,y> [--distance N]` | 省略起点时从屏幕中心滑动，指定节点时在节点内滑动。`--distance` 支持像素值（如 `400`）或屏幕 / 容器比例（如 `0.6`），默认比例为 `0.5` |
| 交互 | `muse type <text> [@ref\|--find T] [--append] [--submit]` | 指定目标时先聚焦，再通过 SDK 语义写入。省略目标时优先写入当前焦点节点，焦点在 App 外时回退到设备输入。支持中文，默认替换，`--append` 追加，`--submit` 输入后提交或回车 |
| 交互 | `muse key <name>` | 通用键含 `HOME`、`ENTER`、`DELETE`、`VOLUME_UP`、`VOLUME_DOWN`。`BACK` 和 `APP_SWITCH` 仅支持 Android。不支持的键返回 `UNSUPPORTED` |
| 深入 | `muse locate <@ref>` | 源码定位：页面归属、组件创建点及可选的历史修改调用栈（[#35](https://github.com/MimicHunterZ/MobileUse/issues/35)） |
| 深入 | 原生对象探针与动态日志断点（命令待定） | 替代原 `muse eval`（[ADR 0008](adr/0008-drop-embedded-js-engine.md)），承接在线查改（[#34](https://github.com/MimicHunterZ/MobileUse/issues/34)）与 `mused` 托管自动放行断点（[ADR 0009](adr/0009-mused-managed-native-debugging.md)、[#36](https://github.com/MimicHunterZ/MobileUse/issues/36)） |
| 深入 | `muse call <module.method> [json]` | 直接调用 SDK 模块方法（[#35](https://github.com/MimicHunterZ/MobileUse/issues/35)） |
| 设备 | `muse install <apk\|ipa\|app>` | 安装应用 |
| 设备 | `muse open <appId> [--restart]` | 启动应用，`--restart` 先结束再启动 |
| 设备 | `muse pull <path> [-o dir]` | 从目标 App 沙盒拉取文件，`<path>` 相对于沙盒根目录 |
| 设备 | `muse logs [-f] [--since 1m] [--grep T]` | 读取设备日志，`-a/--app` 按 App 过滤。`-f` 持续输出 NDJSON，不阻塞同锁下的其他命令。iOS 模拟器原生支持实时流，iOS 17+ 真机依赖可选日志后端 |

除 `type` 优先使用 SDK 语义输入外，规划中的交互命令通过设备注入真实输入。Android 使用 `adb`，iOS 真机使用 `WDA`，iOS 模拟器优先使用无需 WDA 的 HID 注入。按节点点击或滑动时使用 SDK 计算的 `tapPoint`，部分遮挡时选择露出的区域。目标节点位于屏幕外时不执行操作，返回 `OFFSCREEN`，其他情况不做预判拦截。

结果包含 `via`（`adb` / `simhid` / `wda` / `sdk`）和实际接收者 `hit`。`type` 的 `hit` 是实际接收输入的焦点节点。触摸未命中目标时返回 `TAP_MISSED`，App 未收到触摸时返回 `NOT_DELIVERED`。

## 5. 输出与退出码

常规命令成功及所有命令失败均返回 `{ok, command, data|error, meta}` JSON 信封；`muse tree` 默认输出紧凑文本，`--format yaml` 返回裸 YAML，`--format json` 返回 JSON 信封（示例与差异见 [tree 命令契约](commands/tree.md#4-输出格式)）。

以下 `muse find --class EditText` 响应来自 [Android 设备报告 B09](../e2e/mobileuse-android-demo-review.html#B09)。命中节点的父节点 `@1035` 在压缩树中已折叠，可用 `muse tree @1035 --full` 展开。

`find` 分开列出文本类字段，省略未设置的字段。`visibility` 采用 `offscreen(below)`、`blocked? by @47 (DecorView)` 等写法，正常可见时省略。仅禁用节点返回 `disabled: true`。

```json
{
  "ok": true,
  "command": "find",
  "data": {
    "snapshotId": "snap_53",
    "snapshotPath": "/Users/demo/.mobileuse/artifacts/tree-1797133150522-3c2daf33-a3ca-4e40-9405-c09d1d0cac0a.json",
    "matches": [
      {"ref": "@1036", "className": "EditText", "hint": "可编辑", "actions": ["click", "longClick", "setText"], "parent": "@1035"},
      {"ref": "@1037", "className": "EditText", "hint": "只读", "actions": ["click", "longClick"], "parent": "@1035"},
      {"ref": "@1038", "className": "EditText", "hint": "禁用", "disabled": true, "actions": [], "parent": "@1035"}
    ]
  },
  "meta": {"schema": "muse.v1", "ms": 18}
}
```

规划交互与错误响应信封示例：

```jsonl
{"ok": true, "command": "tap", "data": {"via": "adb", "hit": "@12"}, "meta": {"schema": "muse.v1", "ms": 132}}
{"ok": false, "command": "tap", "error": {"code": "DEVICE_BUSY", "message": "…", "data": {"note": "agent-A: login test", "since": "…", "expiresIn": "6m"}}}
{"ok": false, "command": "props", "error": {"code": "NOT_FOUND", "message": "…", "data": {"kind": "node", "ref": "@12"}}}
```

| 退出码 | 错误码 |
|---|---|
| 0 | 成功 |
| 2 | `INVALID_ARGS`、`AMBIGUOUS` |
| 3 | `NOT_FOUND`（设备、App、节点或 Flutter 采集通道未就绪）、`STALE_REF`、`OFFSCREEN` |
| 4 | `LOCK_REQUIRED`、`DEVICE_BUSY` |
| 5 | `ASSERTION_FAILED` |
| 6 | `UNSUPPORTED`、`PROTOCOL_MISMATCH` |
| 7 | `TIMEOUT` |
| 8 | `APP_NOT_FOREGROUND`、`DISCONNECTED` |
| 9 | `TAP_MISSED`、`NOT_DELIVERED` |
| 1 | `INTERNAL`（及其他未映射错误） |

## 6. 典型流程

```bash
muse devices
export MUSE_LOCK=$(muse lock --note "agent-A: 登录流程" | jq -r .data.lockId)
muse tree --depth 4
ref=$(muse find --id input_user | jq -er '.data.matches[0].ref') &&
  muse tree "$ref" --full --format json
muse unlock
```
