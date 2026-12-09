# `muse` CLI 设计

> 状态：草案 v0.1。架构背景见 [architecture.md](architecture.md)。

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
| `--timeout <dur>` | | 单条命令超时，默认 `10s` |
| `--pretty` | | JSON 缩进输出 |

Agent 推荐用法：`lock` 之后 `export MUSE_LOCK=<id>`，后续命令都不用再写。

## 3. 统一格式

| 概念 | 格式 | 示例 |
|---|---|---|
| 节点引用 | `@<ref>`：节点的短编号（主路径，见下） | `@12` |
| 坐标 | `x,y`（与全屏 `screenshot` 对齐的物理像素；仅作为节点树缺失时的兜底） | `540,1200` |
| 查询定位 | `--find <text>`，可配合 `--role` | `--find 登录 --role button` |
| 时长 | 数字加单位 | `500ms`、`5s`、`10m` |

凡是接受目标的命令，都同时支持 `@ref`、`x,y`（仅交互类）和 `--find`。`--find` 命中多个时返回 `AMBIGUOUS`，并在 `data` 中列出候选节点。

**节点引用 `@ref`**（思路同 Playwright MCP 的 `ref=e12`）：

- SDK 内部的节点 id 是长而不透明的字符串，`mused` 把它映射成短编号，省 token，Agent 也不容易抄错。
- **同一个对象只要还活着且未被列表复用到其他内容，编号就不变**，跨多次快照也一样（比 Playwright 每次快照重编号更稳定）。对象被销毁、列表复用重绑定或 App 重启后再用，返回 `NOT_FOUND`。
- 压缩模式和完整模式下，同一节点的编号相同。

## 4. 命令

### 4.1 节点树压缩规则

压缩**只影响显示**：每个节点都有 `@ref`，`find`、`props`、`locate`、`eval` 对任何节点都可用。

| 节点类型 | 压缩模式下 |
|---|---|
| 可交互（有 click / setText / scroll 等动作） | 保留 |
| **带信息**（有 text / label / value / hint，或是有描述的图片） | 保留，即使不可交互 |
| **结构性**（列表、滚动容器、Tab、弹窗、WebView 等挂载点） | 保留 |
| 纯布局包装层（没有信息、没有动作） | 折叠：子节点上提到父级 |
| 不可见（被裁剪、被遮挡、透明、尺寸为 0） | 省略 |

当一段子树被折叠或省略时，在父节点上标注数量，比如 `+3 folded`、`+5 hidden`，让 Agent 知道还有内容。

**可见性三种状态分开判断**：

| 状态 | 判断依据 | 压缩模式下 |
|---|---|---|
| `hidden` | 节点自身：GONE / `isHidden`、累计透明度≈0、尺寸为 0 | 省略，记 `+N hidden` |
| `offscreen` | 在屏幕或父容器裁剪区域之外 | 省略，在滚动容器上记 `+N below` / `+N above` |
| `blocked` | 命中测试：点这里会落到上层的另一个节点 | **保留**，标记 `blocked by @30 (简要描述)` |

- 透明只看节点自身，拦截只看命中测试，两者互不推导。Android 上透明 View 仍会拦截触摸，所以一个节点可以既是 `hidden`，又是别人的拦截者。
- 整层被拦截（例如弹窗下面的整个页面）时，折叠成一行摘要，如 `[blocked by @30] +42 nodes`，需要时用 `tree @ref` 展开。
- 拦截者在压缩模式下不强制显示，标记里的 `@30` 和简要描述已经够用；全量模式本来就包含它。
- iOS 的 `blocked` 由 `hitTest` 精确计算；Android 是推断（Z 值 + 窗口标志 + 触摸消费推断），标为 `blocked? by @30`。这个标记只是提示，以交互命令返回的实际命中为准。
- 只对可交互、可见的节点做命中测试；上层是模态窗口时，整层直接标记，不再逐个节点测试。

要看被压缩的节点时，推荐按下面的顺序从小到大地取，不要一上来就拿全量：

1. `muse find` 按文字、类名或 resourceId 定位，然后用 `muse props @ref`。
2. `muse tree @ref --full`：只展开某棵子树的全量。
3. `muse tree --full`：整棵树的全量。

### 守护进程与环境

| 命令 | 说明 |
|---|---|
| `muse daemon status` | `mused` 状态、版本、已连接设备数 |
| `muse daemon stop` | 停止 `mused`（下次任意命令会自动拉起） |
| `muse doctor` | 检查 adb、Xcode 工具、WDA 等依赖 |

### 发现

| 命令 | 说明 |
|---|---|
| `muse devices` | 设备列表：id、平台、型号、系统版本、锁状态 |
| `muse apps` | 已接入 SDK 的 App 列表：appId、pid、前后台、支持的模块 |

### 锁

| 命令 | 说明 |
|---|---|
| `muse lock [--ttl 10m] [--note <text>]` | 锁定目标设备，返回 `lockId` |
| `muse unlock [--force]` | 释放当前锁；`--force` 强制释放目标设备的残留锁（如原 Agent 异常退出） |
| `muse locks` | 所有设备的锁：持有者备注、获取时间、剩余时间 |

### 看

| 命令 | 说明 |
|---|---|
| `muse tree [@ref] [--full] [--depth N] [--format yaml\|json]` | 节点树快照；默认压缩（见 §4.1）并输出**裸 YAML**（含 `snapshotId`，不输出坐标），`--format json` 输出统一 JSON 信封，`--full` 不压缩，给出 `@ref` 时只看该子树 |
| `muse find [text] [--role R] [--class C] [--id RID] [--exact]` | 在**完整树**上搜索（至少提供一个条件，支持无文本图标按 `--id`/`--role`/`--class` 查找），压缩掉的节点也能搜到，返回匹配的 `@ref` 列表 |
| `muse props <@ref>` | 节点的完整属性（不压缩，含统一像素坐标 `bounds` 与各 Provider 的扩展属性） |
| `muse screenshot [@ref] [-o file]` | 全屏截图；给出节点时只截该节点；默认落盘到 `~/.mobileuse/artifacts/`（自动滚动清理）并返回文件路径 |

### 验

| 命令 | 说明 |
|---|---|
| `muse assert <@ref\|--find T> [--exists\|--gone] [--text T] [--enabled] [--checked] [--visible] [--wait 5s]` | 断言节点状态（多条件为 AND 关系）；`--gone` 时目标不存在即通过；`--wait` 表示在时限内轮询直到成立 |
| `muse diff <snapshotId>` | 当前树和某次快照的差异 |

### 动

| 命令 | 说明 |
|---|---|
| `muse tap <@ref\|x,y\|--find T>` | 点击（主路径用 `@ref` / `--find`，`x,y` 仅兜底） |
| `muse longpress <@ref\|x,y\|--find T> [--duration 1s]` | 长按 |
| `muse swipe <@ref\|x,y\|--find T> <up\|down\|left\|right\|x,y> [--distance N]` | 滑动；从节点出发时在节点内滑动；`--distance` 支持像素（如 `400`）或屏幕/容器比例（如 `0.6`，默认 `0.5`） |
| `muse type <text> [@ref\|--find T] [--append] [--submit]` | 输入文本；带目标时先聚焦再走 SDK 语义写入（默认替换，支持中文）；无目标时优先写当前焦点节点，不在 App 内再退回设备输入；`--submit` 输入后提交/回车 |
| `muse key <name>` | 按系统键。通用：`HOME`、`ENTER`、`DELETE`、`VOLUME_UP`、`VOLUME_DOWN`；仅 Android：`BACK`、`APP_SWITCH`。不支持的键返回 `UNSUPPORTED` |

交互类命令的共同行为：

- 除 `type` 优先走 SDK 语义输入外，其余全部通过设备级真实手势注入（adb / WDA），不做预判拦截。
- 按节点点击/滑动时命中 SDK 算出的可点位置 `tapPoint`，不固定点中心；节点部分被遮挡时，点露出来的部分。
- 结果带 `via`（`adb` / `wda` / `sdk`）和实际接收者 `hit`（`type` 报告实际接收输入的焦点节点）。没命中目标时返回 `TAP_MISSED`；App 没收到触摸（被系统弹窗等拦住）时返回 `NOT_DELIVERED`；节点在屏幕外时返回 `OFFSCREEN`（不执行）。

### 深入

| 命令 | 说明 |
|---|---|
| `muse locate <@ref>` | 源码定位：创建位置、设置文本的位置等 |
| `muse eval [code] [-f file] [--node @ref]` | 在 App 内执行 JS（传内联 `code` 或 `-f file`）；给出 `--node @ref` 时 `this` 指向该节点对象 |
| `muse call <module.method> [json]` | 直接调用 SDK 模块方法，用于新能力或调试 |

### 设备

| 命令 | 说明 |
|---|---|
| `muse install <apk\|ipa\|app>` | 安装 |
| `muse open <appId> [--restart]` | 启动 App；`--restart` 先结束再启动 |
| `muse pull <path> [-o dir]` | 从目标 App 的沙盒拉取文件 |
| `muse logs [-f] [--since 1m] [--grep T]` | 设备或 App 日志（传 `-a/--app` 时按目标 App 过滤）；`-f` 以 NDJSON 持续输出，且不阻塞同锁下的其他命令 |

## 5. 输出与退出码

常规命令成功与所有命令失败统一使用 JSON 信封（全链路统一单层 `error.code`）：

```json
{"ok": true, "command": "tap", "data": {"via": "adb", "hit": "@12"}, "meta": {"schema": "muse.v1", "ms": 132}}
{"ok": false, "command": "tap", "error": {"code": "DEVICE_BUSY", "message": "…", "data": {"note": "agent-A: login test", "since": "…", "expiresIn": "6m"}}}
{"ok": false, "command": "props", "error": {"code": "NOT_FOUND", "message": "…", "data": {"kind": "node", "ref": "@12"}}}
```

`muse tree` 默认直接输出裸 YAML（不含节点坐标，省 token；加 `--format json` 时改用上面的 JSON 信封）：

```yaml
snapshotId: snap_01
app: com.example
tree:
  - @1 window "登录":
      - @4 input hint="用户名"
      - @5 button "登录" [click]
      - @6 list (+3 folded, +12 below)
```

| 退出码 | 错误码 |
|---|---|
| 0 | 成功 |
| 2 | `INVALID_ARGS`、`AMBIGUOUS` |
| 3 | `NOT_FOUND`（设备、App、节点）、`OFFSCREEN` |
| 4 | `LOCK_REQUIRED`、`DEVICE_BUSY` |
| 5 | `ASSERTION_FAILED` |
| 6 | `UNSUPPORTED` |
| 7 | `TIMEOUT` |
| 8 | `APP_NOT_FOREGROUND`、`DISCONNECTED` |
| 9 | `TAP_MISSED`、`NOT_DELIVERED`（手势已执行，但没有落到目标上） |
| 1 | 其他内部错误 |

## 6. 典型流程

```bash
muse devices
export MUSE_LOCK=$(muse lock --note "agent-A: 登录流程" | jq -r .data.lockId)
muse tree --depth 4
muse tap --find 登录 --role button
muse type "alice" --find 用户名
muse assert --find 欢迎 --exists --wait 5s
muse unlock
```
