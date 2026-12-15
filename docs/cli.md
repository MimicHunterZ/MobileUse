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
| 观察 | `muse screenshot [-o file]` | 全屏截图并默认落盘至 `$MUSE_HOME/artifacts/`；Android `FLAG_SECURE` 页面返回明确错误 |
| 校验 | `muse assert <@ref\|--find T> [--exists\|--gone] [--text T] [--enabled] [--checked] [--visible] [--wait 5s]` | 多条件 AND 断言；`--gone` 以目标不存在通过；`--wait` 轮询直到成立 |
| 校验 | `muse diff` | 界面变化对比（M2 待设计基线来源与参数） |
| 交互 | `muse tap` / `longpress` / `swipe` / `type` / `key` | 详见下方交互契约（[#11](https://github.com/MimicHunterZ/MobileUse/issues/11)） |
| 深入 | `muse locate <@ref>` | 源码定位：页面归属、组件创建点及可选调用栈（[#35](https://github.com/MimicHunterZ/MobileUse/issues/35)） |
| 深入 | 原生对象探针与动态日志断点 | 替代原 `muse eval`（[ADR 0008](adr/0008-drop-embedded-js-engine.md)），承接在线查改（[#34](https://github.com/MimicHunterZ/MobileUse/issues/34)）与 `mused` 托管自动放行断点（[ADR 0009](adr/0009-mused-managed-native-debugging.md)、[#36](https://github.com/MimicHunterZ/MobileUse/issues/36)） |
| 深入 | `muse call <module.method> [json]` | 直接调用 SDK 模块方法（[#35](https://github.com/MimicHunterZ/MobileUse/issues/35)） |
| 设备 | `muse install` / `open [--restart]` / `pull <path>` / `logs [-f] [--since 1m] [--grep T]` | 应用安装、启停、沙盒相对路径拉取及不阻塞同锁命令的 NDJSON 日志流 |

规划中的交互命令共用以下对外契约：

- 支持 `@ref`、`x,y`（兜底）和 `--find <text>`；除 `type` 优先走 SDK 语义输入（无目标时写入当前焦点节点，否则退回设备输入）外，其余走设备级真实手势注入（Android `adb`、iOS 真机 `WDA`、iOS 模拟器优先无 WDA 的 HID 注入），不做预判拦截。
- 按节点点击或滑动时命中 SDK 计算的可点区域 `tapPoint`（部分遮挡时点露出部分）；`swipe` 省略起点时从屏幕中心滑动，指定节点时在节点内滑动；`key` 通用键含 `HOME`、`ENTER`、`DELETE`、`VOLUME_UP`、`VOLUME_DOWN`，`BACK` / `APP_SWITCH` 仅支持 Android，不支持返回 `UNSUPPORTED`。
- 结果附带 `via`（`adb` / `simhid` / `wda` / `sdk`）和实际接收者 `hit`；未命中返回 `TAP_MISSED`，未被 App 收到返回 `NOT_DELIVERED`，节点在屏幕外不执行并返回 `OFFSCREEN`。

## 5. 输出与退出码

常规命令成功及所有命令失败均返回 `{ok, command, data|error, meta}` JSON 信封；`muse tree` 默认输出紧凑文本，`--format yaml` 返回裸 YAML，`--format json` 返回 JSON 信封（示例与差异见 [tree 命令契约](commands/tree.md#4-输出格式)）。

以下 `muse find --class EditText` 响应来自 [Android 设备报告 B09](../e2e/mobileuse-android-demo-review.html#B09)（`data` 中 `@1035` 在压缩树中已折叠，可用 `muse tree @1035 --full` 展开；文本类字段分开列出并省略未设置字段，正常可见省略 `visibility`、`disabled: true` 仅禁用时出现）：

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
