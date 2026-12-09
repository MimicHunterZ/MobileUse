# MobileUse 架构

> 状态：草案 v0.2。本文是架构的单一真源；决策变化时先改本文，再改代码。

## 1. 定位与范围

MobileUse 让 AI Agent 像人一样**使用手机**：读懂运行中 App 的 UI 与内部状态，在真机或模拟器上操作，并给出可判定的验证结果。**只在本机运行**：CLI、守护进程、设备都在同一台开发机上。

**v1 范围**

| 包含 | 不包含（只保留扩展点） |
|---|---|
| `muse` CLI：看树、搜索、属性、断言、截图、交互、源码定位、JS 探针 | 实时预览与可视化控制 |
| `mused`：设备与 App 发现、设备锁、命令路由、输入分发 | 视频流 / 录屏 |
| Android（adb）、iOS 真机与模拟器（WDA + simctl + devicectl + usbmux） | 页面变化订阅 |
| Android SDK：View + Compose；iOS SDK：UIKit | App 内合成触摸（iOS）；SwiftUI / WebView / Flutter |

**设计原则**

1. **只面向 Agent**：所有输出都是稳定的结构化数据，错误码可判定；不做按终端切换的人类渲染层。
2. **协议即契约**：CLI、`mused`、SDK 之间只通过 `protocol/` 定义的消息交互，三端类型都从 schema 生成。
3. **`mused` 不认识业务**：App 能力由 SDK 模块声明，`mused` 只做发现、权限、路由；新增 App 能力不改 `mused`。
4. **宿主零侵入**：接入只需加 debug 依赖；扩展通过独立库加自动发现，Release 包里不含 MobileUse 代码。

## 2. 总体架构

```mermaid
flowchart LR
  CLI["muse CLI（每次调用一个进程）"] -->|"Unix socket"| D
  subgraph D["mused（本机常驻守护进程）"]
    GW["Gateway"] --> RT["Router"]
    RT --> REG["Registry"]
    RT --> LOCK["LockManager"]
    RT --> IR["InputRouter"]
    RT --> AL["AppLink"]
    IR --> BE["Backends：adb / WDA / simctl / devicectl / usbmux"]
    AL --> BE
    SYM["Symbolicator"]
  end
  BE -->|"USB / 模拟器"| Phone
  subgraph Phone["设备"]
    SDK["App 内 MobileUse SDK"]
  end
  AL -->|"mused 通过 USB 主动连接 App"| SDK
```

| 组件 | 职责 | 不负责 |
|---|---|---|
| `muse` | 参数解析、目标解析、把结果输出为 JSON 或裸 YAML 快照 | 平台分支、坐标换算、设备工具调用 |
| `mused` | 设备与 App 发现、设备锁、按方法路由、输入分发、iOS 符号化；长期持有 WDA 会话与 App 连接 | 理解 App 方法语义 |
| SDK | App 进程内语义：节点树、属性、节点截图、语义动作、源码定位、JS 探针 | 坐标输入、系统 UI、文件 |

**为什么需要常驻的 `mused`**：WDA 会话启动要几秒，App 连接和端口转发要复用，设备锁和节点 id 需要跨命令保持。CLI 每次调用都是一个短进程，这些状态只能放在常驻进程里。

**生命周期**：任意 `muse` 命令发现 `mused` 未运行时，自动在后台拉起；另外提供 `muse daemon status|stop` 用于查看状态和重启。CLI 与 `mused` 通过 `~/.mobileuse/mused.sock` 通信，文件权限即访问控制，不占 TCP 端口。

## 3. 仓库结构

```text
MobileUse/
├── protocol/                 # 协议 schema（TypeBox，单一真源）+ 代码生成
│   ├── schema/
│   ├── script-prelude/       #   两端共享的 JS 探针 prelude
│   └── codegen/              #   JSON Schema → Kotlin / Swift（M0 验证 quicktype，必要时换轻量自研）
├── packages/                 # TypeScript（pnpm workspace）
│   ├── protocol/             #   TS 类型 + 运行时校验
│   ├── rpc/                  #   RPC 引擎、分帧、二进制附件
│   ├── mused/
│   └── cli/                  #   npm: @mimichunterz/mobileuse，bin: muse
├── sdk/
│   ├── android/              # Gradle 多模块
│   └── ios/                  # SPM targets 源码
├── Package.swift             # SPM 要求位于仓库根
├── e2e/                      # 端到端测试与金样
└── docs/
```

**TS 工具链**：Node 26（Active LTS）、pnpm workspace、TypeScript、tsdown（打包）、vitest（测试）、Biome（检查与格式化）。

## 4. 协议

### 4.1 两条链路

| 链路 | 两端 | 传输 |
|---|---|---|
| **CLI 链路** | `muse` ↔ `mused` | Unix domain socket |
| **App 链路** | `mused` → SDK | 设备本地 socket，由 `mused` 经 USB 主动连接（§4.4） |

两条链路使用同一种分帧：`4 字节总长度 + 1 字节类型（0x01 JSON | 0x02 BLOB）+ payload`，SDK 和 CLI 都不需要 WebSocket 库。

### 4.2 消息模型

```text
request   {id, method, params}
response  {id, result} | {id, error: {code, message, data?}}
event     {method, params}                 // 无 id，单向推送
```

- **方法命名空间**：`<module>.<method>`，例如 `ui.getTree`、`script.eval`、`source.resolve`。
- **错误码**：全链路（SDK ↔ `mused` ↔ CLI）统一为单层字符串枚举，直接放在 `error.code`，如 `NOT_FOUND`（`data.kind: "device" | "app" | "node"`）、`OFFSCREEN`、`APP_NOT_FOREGROUND`、`UNSUPPORTED`、`TIMEOUT`、`LOCK_REQUIRED`、`DEVICE_BUSY`、`TAP_MISSED`、`NOT_DELIVERED`。CLI 退出码由 `error.code` 直接映射。
- **二进制附件**：截图等大对象不进 JSON。JSON 响应中写 `{"$blob": "<id>"}`，随后在同一条连接上紧跟对应的 BLOB 帧；BLOB payload 格式为 `2 字节 id 长度 + UTF-8 id + 原始字节`（单附件设大小上限），接收端按 `<id>` 关联并落盘。

### 4.3 会话握手与能力声明

App 链路建立后，SDK 先发 `session.hello`：

```jsonc
{
  "protocol": 1,
  "sdk": {"version": "0.1.0", "platform": "android"},
  "app": {"id": "com.example", "name": "Example", "version": "1.2.3", "pid": 12345},
  "device": {"osVersion": "15", "model": "Pixel 8", "simulatorUdid": null},
  "screen": {"width": 1080, "height": 2400, "unit": "px", "scale": 2.625, "rotation": 0},
  "modules": [
    {"name": "ui", "version": 1, "methods": ["getTree", "search", "getNodes", "getTapPoint", "snapshot", "perform", "observeTouchStart", "observeTouchEnd"]},
    {"name": "script", "version": 1, "methods": ["eval"]},
    {"name": "source", "version": 1, "methods": ["resolve"]}
  ]
}
```

- 没有初始化步骤：声明即可调用，调用无状态。
- `hello.screen` 仅作为初始信息；`ui.getTree`、`ui.getTapPoint` 等调用会附带实时 `screen`（含当前旋转、缩放与窗口原点偏移），避免旋转、折叠屏或分屏后坐标换算失效。
- `modules` 用于提前判定能力，不支持时直接返回 `UNSUPPORTED`。
- 协议主版本不兼容时，`mused` 拒绝会话并给出明确错误；模块版本独立演进。

### 4.4 App 发现与身份：由 `mused` 主动连接 App

App 内的 SDK 在设备本地**监听**一个 socket，然后等待；`mused` 通过某台设备的 USB 通道**连接**过去。连接走的是哪台设备的通道，就确定了是哪台设备上的哪个 App，因此不需要证书，也不需要给连接打标签。

| 平台 | SDK 监听 | `mused` 发现与连接 |
|---|---|---|
| Android | abstract socket `mobileuse_<pid>` | 读 `/proc/net/unix` 发现 socket → `adb -s <serial> forward tcp:0 localabstract:mobileuse_<pid>`（断连/退出时清理转发） |
| iOS 真机 | `127.0.0.1` 端口段 `27100–27119` 中第一个空闲端口 | 经 usbmux 对该设备逐个探测端口段 |
| iOS 模拟器 | 同上（与宿主共享网络） | 直连 localhost 端口段；用 hello 中的 `simulatorUdid`（取自 `SIMULATOR_UDID` 环境变量）归属到具体模拟器 |

- 天然支持多设备、多 App：每个进程有独立的 socket 或端口；iOS App 进入后台挂起导致断连时，返回前台后由 `AppLink` 自动重连。
- **两端做法不同的原因**：Android 有 abstract socket，可以用带 pid 的名字，并通过 adb shell 读 `/proc/net/unix` 精确列出；iOS 没有 abstract socket，也没有设备 shell，usbmux 只能连接设备上的 TCP 端口，所以只能在约定的端口段里探测。模拟器和宿主机共享网络，多个模拟器、多个 App 也需要端口段来避免冲突。
- **访问控制**：Android 校验对端 uid 为 `shell (2000)` 或 `root (0)`（兼容 `adb root` 调试模拟器）；iOS 只绑定 loopback；SDK 只存在于 debug 构建。
- App 目标 id：`<deviceId>/<appId>`，同一 App 多进程时追加 `:<pid>`。

## 5. `mused`

| 模块 | 说明 |
|---|---|
| Gateway | 监听 Unix socket，处理 CLI 请求 |
| Registry | 设备 → App 两级注册表；维护每个 App 的 `@ref` 短编号映射与 `snapshotId` 缓存（设上限，App 断连或重启时清理） |
| LockManager | 设备锁（§6） |
| Router | 按方法前缀路由：`device.*` 交给 Backend，`app.call {target, method, params}` 透传给 SDK，`input.*` 交给 InputRouter；`mused` 不解析 App 方法 |
| InputRouter | 交互意图 → 选择 InputBackend → 坐标换算 → 触摸观察编排 → 执行（§7） |
| AppLink | 按 §4.4 发现并连接 App，维持连接，断线后重连 |
| Backends | `AdbBackend`、`WdaBackend`、`SimctlBackend`、`DevicectlBackend`、`UsbmuxBackend`：设备发现、shell、输入、全屏截图、安装、拉取文件、打开 App、日志 |
| Symbolicator | iOS 源码定位：按 binary UUID 在 dSYM 搜索路径中查找，用 `atos` 符号化 |

平台工具差异全部收敛在 Backends 内；CLI 不出现平台分支。iOS 17+ 真机的设备管理、安装、启动与沙盒拉取优先走本机 Xcode 自带的 `xcrun devicectl`（`UsbmuxBackend` 专职真机本地端口转发；`WdaBackend` 依赖本机预配置 WDA 或已运行的 WDA 服务）。App 方法本身的平台差异由 `modules` 声明表达。

## 6. 设备锁

目的：多个 Agent 并行时，每个 Agent 都能**明确知道设备正在被谁使用**，而不是发现执行结果莫名其妙变了。

- `muse lock [--ttl 10m] [--note "..."]`（通过 `-d/--device` 指定设备，仅有一台时可省略）返回 `lockId`。Agent 之后用 `--lock <id>` 或环境变量 `MUSE_LOCK` 携带它；携带 `lockId` 后已唯一绑定设备，可省略 `-d`。
- **凡是触达设备或 App 的命令都要求持锁**；只读 `mused` 自身状态的命令（`devices`、`apps`、`locks`）不要求。
- 每条命令都会给锁续期；超过 TTL 没有任何命令时，锁自动释放；Agent 异常退出残留锁时，可用 `muse unlock --force` 强制释放。
- 设备被他人持有时返回 `DEVICE_BUSY`，`data` 中带上持有者的 `note`、获取时间和剩余时间，Agent 可以据此等待或换设备。
- 同一把锁内，`mused` 对每台设备的常规命令排队执行，保证单条命令内部的多个步骤不被打断；**只读流式命令（如 `muse logs -f`）绕过串行队列**，不阻塞同锁下的其他命令。

## 7. 交互：InputRouter 与 InputBackend

```mermaid
flowchart LR
  CLI["muse tap / type / swipe / key"] --> IR["InputRouter"]
  IR --> DEV["设备输入：adb input / WDA"]
  IR --> SEM["语义动作：节点的 perform（经 SDK）"]
  IR -.->|"以后"| INAPP["App 内合成触摸（iOS）"]
```

- **意图**（与平台无关）：`tap{node|point}`、`longPress`、`swipe`、`type{text, node?}`、`key{HOME|BACK|…}`。
- **InputBackend 声明能力**：支持哪些意图、是否接受节点、能否操作系统 UI。
- **选择策略**：
  - `tap`、`longPress`、`swipe`、`key` 走设备级真实手势注入（v1：Android `[adb]`，iOS `[WDA]`），尽量模拟真实用户。
  - `type` 带目标节点时优先走 **SDK 语义 `setText`**（先聚焦目标节点再写入，解决 Android `adb input text` 不支持中文与难以可靠替换文本的问题；iOS 写入后补发 `.editingChanged` 与 `textDidChangeNotification`）；不带目标节点时先尝试写入当前焦点节点，不在 App 内再退回 `[adb]` / `[WDA]` 键盘输入。
  - 以后加 iOS App 内合成触摸，只需新增 InputBackend 并调整优先级链配置。
- **坐标约定与换算只在 InputRouter 做**：
  - Agent 主路径始终用 `@ref` / `--find` 操作，正常节点树输出不包含坐标，Agent 无需关心坐标单位。
  - 仅在节点树缺失时的兜底坐标输入（`muse tap x,y` 等）及 `props` 的 `bounds` 对外统一为**全屏截图物理像素**（与 `muse screenshot` 一致，抹平 Android px 与 iOS pt 差异）。
  - SDK 内部上报 `tapPoint` / `bounds` 时附带原生单位（Android `px` / iOS `pt`）与实时屏幕参数，`InputRouter` 统一换算为目标后端坐标（`adb` px / `WDA` pt）。
- 结果携带 `via`（如 `adb` / `wda` / `sdk`），说明实际由谁执行。

### 7.1 可点位置 `tapPoint`

按节点操作时，不固定点中心，由 `InputRouter` 向 SDK 调用 `ui.getTapPoint` 按需计算一个真正可点的位置（附带实时屏幕与窗口参数）：

1. 可见区域 = 节点 bounds ∩ 屏幕 ∩ 各级父节点的裁剪区域，再减去上层会拦截触摸的区域：模态窗口、层级更高且消费触摸的节点、软键盘、系统栏（WindowInsets / 键盘 frame）。
2. 在剩余区域中取最大矩形的中心，并向内缩进几个像素，避开边缘。
3. 用命中测试复核该点（iOS 用 `hitTest` 精确复核；Android 推断）；不通过就退回到网格采样。
4. 节点完全在屏幕外时返回 `OFFSCREEN`，并给出滑动方向提示；这个坐标在屏幕上不存在，用户也点不到。

### 7.2 实际命中观察

触摸类交互不做预判拦截：由 `InputRouter` 在注入手势前后分别调用 `ui.observeTouchStart` / `ui.observeTouchEnd`，中间照常通过 adb / WDA 注入手势，由 SDK 旁听触摸分发并报告**实际接收者**。

| 平台 | 观察方式 |
|---|---|
| iOS | swizzle `UIApplication.sendEvent(_:)`，读 `UITouch.view`（后续可按需补充 `UIGestureRecognizer` 接管判定） |
| Android View | 监听全部窗口（Activity / Dialog / `PopupWindow`）的触摸分发；debug 构建内通过轻量纯 Java hidden API bypass（无 native `.so`）读取 `ViewGroup.mFirstTouchTarget` 链定位真实消费者；若极端 ROM 反射失效，自动降级为坐标命中推断并标记 `inferred: true` |
| Compose | 在 `AndroidComposeView` 内用 Compose 的命中测试定位到具体节点 |

- 按下（`ACTION_DOWN` / `.began`）时登记初始接收者（防止点击后页面跳转、节点立即销毁）；若在 `ACTION_MOVE` 阶段被父级滚动容器通过 `onInterceptTouchEvent` 接管（`mFirstTouchTarget` 清空），更新记录为实际拦截的滚动容器。
- 命中目标或其子孙：成功。被其他节点接走：`TAP_MISSED`，附 `hit`。App 完全没收到触摸：`NOT_DELIVERED`，说明被系统 UI 或其他 App 拦住。
- 长按、滑动同样报告实际接收者（滑动报告接收手势的滚动容器）；输入（`type`）不走触摸分发，直接报告当前实际接收输入的焦点节点（Android `findFocus()` / iOS `firstResponder`）。

## 8. SDK

### 8.1 内核分层（两端同构）

```mermaid
flowchart TB
  TR["Transport：本地监听、分帧"] --> RO["Router：方法分发、超时、错误码"]
  RO --> MODS["Modules：ui / source / script / 扩展模块"]
  MODS --> KS["Kernel：NodeRegistry、MainThread、BlobStore、Screen"]
  MODS --> NS["NodeProvider SPI"]
  NS --> S1["ViewProvider / UIKitProvider"]
  NS --> S2["ComposeProvider"]
  NS --> S3["以后：SwiftUI / WebView / Flutter"]
```

- **Module**：`name`、`version`、`methods`、`onAttach(ctx)`、`onDetach()`。Android 通过 ServiceLoader 自动发现，iOS 通过注册表自动发现。
- **NodeRegistry**：为节点分配不透明 id（`providerId + localKey`），弱引用持有对象，虚拟节点可重新解析；列表复用（`RecyclerView` / `UICollectionView`）重新绑定到新数据后视为新节点，避免旧 id 静默指向其他内容；页面重建或节点失效后返回 `NOT_FOUND`（`data.kind: "node"`）。
- **MainThread**：所有 UI 读取在主线程执行，带时间预算；App 不在前台时返回 `APP_NOT_FOREGROUND`。

### 8.2 节点模型、NodeProvider 与 NodeAdapter

两个扩展接口，粒度不同：

- **NodeProvider**：接管**一整个 UI 框架**的子树。例如在 View 树里遇到 `AndroidComposeView`，由 ComposeProvider 接管它下面的所有节点。
- **NodeAdapter**：描述**某一类组件**。例如告诉 SDK"某个第三方图表控件该怎么读出文本和子元素"。它只是 ViewProvider / UIKitProvider 内部的扩展点。

统一节点结构（CLI 的快照、搜索、断言、diff 只依赖它）：

```text
Node { id, role, className, text, label, hint, value, resourceId,
       bounds(平台原生坐标), state{visible, enabled, checked, selected, focused, scrollable},
       visibility{hidden | offscreen | blocked(by, inferred)},
       actions[click|longClick|setText|scroll…], origin, ext{命名空间扩展} }
```

```kotlin
interface NodeProvider {
  val id: String
  val priority: Int
  fun claims(host: Any): Boolean                       // 认领挂载点
  fun snapshot(mount: Any, ctx: SnapshotContext): NodeSubtree
  suspend fun snapshotAsync(mount: Any, ctx: SnapshotContext): NodeSubtree = snapshot(mount, ctx)  // 异步来源，如 WebView
  fun resolve(localKey: String): NodeHandle?
}
interface NodeHandle {
  fun describe(): Node
  fun perform(action: NodeAction): ActionResult         // 语义动作
  fun snapshotImage(): Image?
  val target: Any?                                      // 交给 script 模块的原始对象
}
interface NodeAdapter<T> {                              // 用组件的公开 API 描述它
  fun describe(target: T, b: NodeBuilder)
  fun children(target: T): List<Any> = emptyList()
}
```

**组件语义来源**（同一节点有多个来源时，按以下顺序取第一个）：

1. `NodeAdapter`（独立的 debug 库，自动发现；以后也可由 script 在运行时注册）
2. 内置描述（TextView、UILabel 等）
3. 无障碍语义（Android `AccessibilityNodeProvider` 虚拟节点；iOS `accessibilityElements`）
4. 启发式反射：默认关闭，开启后节点标记 `origin: heuristic`

### 8.3 内置模块

| 模块 | 方法 | Android | iOS |
|---|---|---|---|
| ui | `getTree`、`search`、`getNodes`、`getTapPoint`、`snapshot`、`perform`、`observeTouchStart`、`observeTouchEnd` | View + Compose（SemanticsOwner） | UIKit |
| source | `resolve` | Gradle 插件对 debug 构建做 ASM 插桩记录调用点；Compose 取 SourceInformation | swizzle + backtrace，由 `mused` 符号化 |
| script | `eval` | Rhino（Java 反射） | JavaScriptCore + ObjC runtime 桥（KVC、NSInvocation；只读和调用，不做热修复） |

**script prelude**（两端共享，位于 `protocol/script-prelude/`）：`$node(id)`、`$get(obj, 'a.b')`、`$set`、`$call(obj, name, ...args)`、`$classOf`、`$fields`、`console.*`。默认在主线程执行，带超时。

### 8.4 平台产物

**Android**（groupId `io.github.mimichunterz`，minSdk 26）

| artifact | 内容 |
|---|---|
| `mobileuse-core` | Transport、Router、Kernel、NodeProvider SPI |
| `mobileuse-sdk` | 聚合包：core + ViewProvider + ui / source / script 模块；通过 androidx.startup 自启 |
| `mobileuse-compose` | ComposeProvider |
| `mobileuse-gradle-plugin` | 只对 debug variant 插桩，记录源码定位的调用点 |

宿主接入：`debugImplementation("io.github.mimichunterz:mobileuse-sdk:<v>")`，按需应用 Gradle 插件。

**iOS**（SPM，iOS 15+）

| target | 语言 | 内容 |
|---|---|---|
| `MobileUseCore` | Swift | Transport（Network.framework）、Router、Kernel、NodeProvider SPI |
| `MobileUseRuntime` | ObjC | `+load` 自启、ObjC runtime 桥、swizzle、backtrace；以后的私有 API |
| `MobileUseUIKit` | Swift | UIKitProvider |
| `MobileUse` | Swift | 聚合 product：core + UIKit + ui / source / script 模块 |

宿主接入：只在 Debug 配置链接 `MobileUse`。

## 9. `muse` CLI

**目标选择**：`--device <id>`、`--app <appId>`；只有一个候选时自动选择。

**命令分组（v1，详见 [cli.md](cli.md)）**

| 分组 | 能力 |
|---|---|
| 守护进程 | 状态、停止 |
| 发现 | 列设备、列 App |
| 锁 | 获取、释放、查看 |
| 看 | 节点树、搜索、节点属性、截图（全屏 / 节点） |
| 验 | 断言节点状态、前后两棵树的 diff |
| 动 | 点击、长按、滑动、输入、按键 |
| 深入 | 源码定位、JS 探针、通用调用 `call <module.method>` |
| 设备 | 安装、拉取文件、打开 App、日志 |

**输出**：

- 常规命令输出统一 JSON 信封：`{"ok": true, "command": "...", "data": {...}, "meta": {"schema": "muse.v1"}}`；失败时所有命令统一输出 `ok: false` 与 `error.code`；`--pretty` 只负责缩进。
- **唯一特例**：`muse tree` 默认直接输出紧凑的**裸 YAML**（顶部带 `snapshotId`，不输出节点坐标，尽量省 token）；加 `--format json` 时输出统一 JSON 信封。
- 流式命令（日志跟随）输出 NDJSON。
- 输出不随是否在 TTY 中运行而变化。

## 10. 测试策略

| 层 | 手段 |
|---|---|
| 协议 | schema 校验；三端生成类型的编译检查 |
| SDK | 各模块单测；NodeProvider 在 demo App 上的金样快照 |
| `mused` | 单测，加上假 Backend / 假 SDK 的集成测试 |
| 端到端 | `e2e/`：demo App + 真机或模拟器，执行 `muse` 命令序列并比对金样 |

## 11. 里程碑

| 里程碑 | 内容 | 验收 |
|---|---|---|
| **M0 骨架** | monorepo、protocol + codegen、`packages/rpc`、CI | 三端生成类型可编译 |
| **M1 Android 竖切** | SDK 内核 + ViewProvider + ui 模块；`mused`（AdbBackend、AppLink、锁）；CLI 的发现、锁、节点树、搜索、点击 | demo App 上跑通"加锁 → 搜索 → 点击 → 断言" |
| **M2 Android 完整** | ComposeProvider、截图、属性 / 断言 / diff、script（Rhino）、source + Gradle 插件、设备命令 | Compose demo 金样通过 |
| **M3 iOS** | Swift 内核 + UIKitProvider；`mused` iOS（usbmux、simctl、WDA、Symbolicator）；script（JSC）；source | 模拟器与真机跑通 M1/M2 同等命令 |

## 12. 待定问题

1. **iOS 端口段**：多 App 发现用固定端口段（27100–27119）探测，还是用 Bonjour？倾向端口段，简单可控。
2. **M0 Codegen 验证**：实测 `quicktype` 对判别联合类型（`response`、`visibility`、`NodeAction`）生成的 Kotlin / Swift 质量及序列化依赖隔离，如不理想则改用受限 schema 子集的轻量自研生成器。
