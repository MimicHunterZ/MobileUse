# MobileUse 系统架构

`mobileuse` 每次调用只执行一条命令。开发机上的 `mobileuse-daemon` 跨命令管理设备、应用连接和界面记录。触摸与物理按键通过设备系统发送。Debug SDK 在应用内读取框架对象，并在 Android 和 iOS 模拟器上操作当前输入框提交文本和编辑器动作。

## 1. 进程与数据流

```mermaid
flowchart TB
    C["mobileuse CLI"] <-->|"Unix socket"| D["mobileuse-daemon · 目标选择与设备队列"]
    D <-->|"SDK 会话 · 查询、求值与编辑"| S["应用进程 · Debug SDK"]
    D -->|"设备输入"| B["adb 或模拟器 HID"]
    B --> O["系统输入分发"]
    O --> A["应用窗口"]
    S <-->|"采集与编辑"| A
    S <-->|"按引擎请求子树"| F["Flutter 插件与 Dart isolate"]
    D -->|"保存完整界面"| P["开发机快照文件"]
```

[`mobileuse run`](../.agents/skills/mobileuse/references/run.md) 在独立的 Node.js 子进程中执行开发机脚本，纯计算无需启动 `mobileuse-daemon`。子进程按需建立并复用一条守护进程连接。脚本函数与普通命令共用参数校验、[命令执行](../packages/cli/src/execute.ts)和响应校验，每次请求单独计时。子进程通过 IPC 报告每次调用的开始、完成状态和脚本结果，父进程负责回收子进程，在异常退出时保留已知进度，并输出单个 JSON 信封。

[脚本接口](../packages/cli/src/code-mode/api.ts)和[用户脚本](adr/0022-code-mode.md#脚本静态检查的取舍)有不同的检查时机。Node.js 擦除脚本类型后直接执行，调用错误可能在前序操作完成后才出现。

以 `tree → find → tap @ref` 为例，三次调用共用设备锁和应用连接。首次查询后，`find` 会读取最新的完整树。按钮在搜索后移动时，点击前还要复核原实例并重新选点。发送完成后，`mobileuse-daemon` 尝试采集界面，与首次 `tree` 的记录比较。中间的搜索只展示局部，保留原基线。

| 需要解释的行为 | 机制 | 命令或接入 |
|---|---|---|
| 如何读取系统保留的日志，如何处理慢管道 | [设备日志](adr/0024-log-streaming.md) | [logs](../.agents/skills/mobileuse/references/logs.md) |
| 不同窗口和框架的节点如何合并，坐标如何换算 | [UI 快照](architecture/ui-snapshot.md) | [Android](../sdk/android/README.md) · [iOS](../sdk/ios/README.md) |
| 多引擎、混排与原生视图回挂 | [Flutter 引擎与通道](architecture/flutter.md) | [Flutter 接入](../sdk/flutter/README.md) |
| 完整文件里的节点为何没有显示在终端 | [展示压缩](architecture/tree-compression.md) | [tree](../.agents/skills/mobileuse/references/tree.md) |
| 哪些查询复用引用、写入文件或推进基线 | [实时节点查询](architecture/live-node-queries.md) | [操作回执与差异](../.agents/skills/mobileuse/SKILL.md#判断输入结果) |
| 从引用到落点，手势中断后如何释放 | [UI 操作](architecture/ui-input.md) | [输入失败回执](architecture/ui-input.md#输入失败回执) |
| 如何选择当前输入框和触发搜索 | [编辑操作](architecture/ui-input.md#编辑操作) | [type](../.agents/skills/mobileuse/references/type.md) · [fill](../.agents/skills/mobileuse/references/fill.md) · [key action](../.agents/skills/mobileuse/references/key.md#触发编辑器动作) |
| 如何复核源码位置、绑定对象和选择运行时 | [源码定位与代码求值](architecture/runtime.md) | [locate](../.agents/skills/mobileuse/references/locate.md) · [eval](../.agents/skills/mobileuse/references/eval.md) |

### 工具与公共调用

[CLI 连接](../packages/cli/src/daemon-client.ts)在握手时为每条连接安装一次反向请求分发。[普通调用](../packages/cli/src/call-daemon.ts)按方法校验响应。[日志客户端](../packages/cli/src/commands/logs/client.ts)在发出请求后立即用原请求 ID 登记消费者、截止时间和尚未拼接完成的日志正文，最终响应或错误到达时只移除对应订阅。每次反向投递用自己的 RPC ID 确认。CLI 写完 JSONL 或等脚本回调结束才确认完整记录。等待确认时，同一设备队列仍能执行输入。

[守护进程](../packages/mobileuse-daemon/src/server.ts)校验参数，按方法表把参数和[请求上下文](../packages/mobileuse-daemon/src/request.ts)交给对应工具。[日志入口](../packages/mobileuse-daemon/src/logs/handler.ts)从设备锁取得设备 ID，查询设备表后绑定回传函数。[查询](../packages/mobileuse-daemon/src/logs/query.ts)负责平台选择、筛选与取消，[传输](../packages/mobileuse-daemon/src/logs/delivery.ts)负责分帧和确认。应用标识和 PID 用于日志筛选，启动目标由单个应用标识指定。两条路径都无需 SDK 会话。

## 2. 状态归属

| 作用域 | 维护者 | 生命周期 |
|---|---|---|
| 一次 CLI 调用 | [CLI 客户端](../packages/cli/src/daemon-client.ts) 与 [RPC 连接](../packages/rpc/src/connection.ts) | 每次 RPC 请求使用独立 UUID。超时后取消等待，迟到响应不会匹配下一次请求 |
| 守护进程中的设备列表 | [DeviceDirectory](../packages/mobileuse-daemon/src/discovery/device-directory.ts) | 保存已发布的设备列表，供设备管理、日志和输入共用 |
| 一台设备 | [LockManager](../packages/mobileuse-daemon/src/lock-manager.ts) | 锁决定命令能否开始，设备队列串行执行。换锁后队列继续存在 |
| 一台设备上的一个应用 | [SnapshotStores](../packages/mobileuse-daemon/src/snapshot/snapshot-stores.ts) 与 [SnapshotStore](../packages/mobileuse-daemon/src/snapshot/snapshot-store.ts) | 同一应用的多个进程共享对外编号进度和快照目录。`mobileuse-daemon` 重启后重置内存计数，旧文件仍可离线查看 |
| 一个应用进程的一次 SDK 连接 | [AppLink](../packages/mobileuse-daemon/src/session/app-link.ts) 与 [Registry](../packages/mobileuse-daemon/src/session/registry.ts) | 注册握手通过的连接，维护能力声明与前台状态。快照模块按连接隔离引用和差异基线，求值模块按连接记录句柄归属。断连后旧绑定失效 |
| 一次采集 | [SDK 采集内核](architecture/ui-snapshot.md#2-采集内核) | 原生窗口与框架子树在应用内合并。不同框架可能在不同帧采样，合并完成后冻结记录 |

### 协议与扩展边界

CLI 和应用分别与 `mobileuse-daemon` 建立连接。两条链路共用 [RPC](../protocol/schema/rpc.ts)，面向不同调用方。[守护进程契约](../protocol/schema/daemon.ts)处理设备选择、锁、展示和回执。SDK 接收原连接内的目标，返回框架证据。协议升级步骤见 [协议升级与重启](../.agents/skills/mobileuse/references/daemon-stop.md)。

- **跨端协议**由 [schema](../protocol/schema/) 定义，TypeScript 直接使用。原生协议模型供服务和采集器共享，传输层负责帧、编解码、分发和取消。[生成器](../protocol/codegen/plan.ts)按平台、收发方向和响应方式生成编解码器。RPC 信封双向处理。两端 SDK 都直接流式写出 `ui.getTree` 成功响应。测试目标另有单个节点的独立编码器和模拟守护进程所需的反向编解码器。Flutter 插件在桥接层转换 Dart 数据。设计依据见 [ADR 0020](adr/0020-protocol-module-boundaries.md)。
- **[框架接入](adr/0004-build-only-integration.md)** 由 `NodeProvider` 接管子树，`NodeAdapter` 补充现有节点。[通用能力](adr/0006-control-capabilities.md)依据控件语义判断，通用字段与宿主扩展的分界见 [ADR 0019](adr/0019-node-metadata.md)。例如新增混排框架时，宿主 SDK 负责挂载位置和坐标，`mobileuse-daemon` 沿用统一选点和展示逻辑。
- **运行时接入**按连接声明能力。纯原生构建无需 Flutter 依赖，插件注册后才提供 Dart 目标解析和释放。业务对象通过求值结果和句柄传递，避免将业务类型加入通用树协议。

## 3. 发现与会话

`mobileuse` 通过 `$MOBILEUSE_HOME/daemon.sock` 连接守护进程，默认目录为 `~/.mobileuse`，权限为 `0700`。客户端用启动锁协调并发启动。发现设备和建立应用连接是两个步骤，申请设备锁无需先连接应用。

| 平台 | 设备发现 | 应用连接与归属校验 |
|---|---|---|
| Android | [AdbBackend](../packages/mobileuse-daemon/src/discovery/adb-backend.ts) 按 `adb track-devices -l` 的完整列表更新。缺少有效 `transport_id` 的记录不登记，也不沿用旧连接 | 按需从 `/proc/net/unix` 找到 `localabstract:mobileuse_<pid>`，转发至本地 Unix 套接字。`mobileuse-daemon` 核对平台和 PID，SDK 只接受 shell 或 root 对端 |
| iOS 模拟器 | [SimctlBackend](../packages/mobileuse-daemon/src/discovery/simctl-backend.ts) 按 UDID 登记已启动的模拟器 | [SimulatorServer](../sdk/ios/Sources/MobileUseTransport/SimulatorServer.swift) 监听本机回环端口。同机模拟器共享地址，`AppLink` 按端点去重，再按握手中的 UDID、应用标识和 PID 与模拟器进程列表核对 |

[守护进程](../packages/mobileuse-daemon/src/server.ts)分别管理 [DeviceDiscovery](../packages/mobileuse-daemon/src/discovery/device-directory.ts) 和 `AppLink`。`DeviceDiscovery` 监听 Android 设备，共享模拟器刷新任务，将两端结果合并后发布到 `DeviceDirectory`。停止 `AppLink` 只取消会话侧的等待，其他调用仍可取得刷新结果。单独用设备后端创建 `AppLink` 时，它负责启停自己创建的 `DeviceDiscovery`，复用 `Registry` 时也会重新建立监听和刷新任务。

设备表发布后，`Registry` 注销已消失的模拟器上的应用，关闭对应连接并清理其快照绑定。刷新设备列表本身不扫描应用。

指定已登记的模拟器查询应用时，`AppLink` 复用设备记录，仍扫描共享端口并验证新连接。目标没有应用连接、发现新模拟器或查询全部设备时，重新执行 `simctl list`。

[AdbForwards](../packages/mobileuse-daemon/src/discovery/adb-forwards.ts) 在 `$MOBILEUSE_HOME` 记录转发归属。SDK 套接字转发随会话释放，Dart VM Service 临时 TCP 转发随求值释放。Unix 转发先登记再创建，动态 TCP 端口分配后立即登记，登记失败时撤销转发。守护进程异常退出后，同目录的新进程仅回收登记进程已退出且设备、本地地址和远端目标仍匹配的映射。进程号仍在使用或 adb 不可用时保留记录，供下次启动重试。

### 建立与断开

[协议版本](../protocol/schema/common.ts)使用独立于软件发布版本的整数，发生不兼容变更时递增。两条链路握手都要求版本相等。应用扫描只向当前请求报告已核实归属的协议冲突，不将被拒绝的进程登记为会话。CLI 的处理方式见 [apps](../.agents/skills/mobileuse/references/apps.md)。

SDK 在 [`session.hello`](../protocol/schema/session.ts) 中报告应用、前台状态和模块能力。`mobileuse-daemon` 核对版本与归属，通过后先发送 `session.welcome`，再为前台会话启动心跳。Android 和 iOS SDK 等待握手时只接受版本匹配的 `session.welcome` 或拒绝连接的 `session.reject`。提前到达的心跳、请求、取消消息和握手后的重复握手都会导致断连。命令所需能力缺失时返回 `UNSUPPORTED`。握手中的屏幕参数只用于初始化，采集时重新读取。

Android 依据已启动且未停止的 Activity 判断前台，iOS 依据应用激活与失活通知更新。界面查询、源码定位和限定应用的输入要求前台。Android 输入还要在设备侧核对焦点窗口（例如系统权限框出现时，应用可以仍在前台但已失去焦点）；iOS 模拟器编辑输入由 SDK 在 `@MainActor` 核对应用活跃状态与唯一前景场景。

后台或 iOS 原生调试器附着期间暂停心跳计时，连接关闭仍然生效。SDK 同时只保留一个活跃会话。另一个守护进程连接同一应用时会替换旧会话。断连或心跳超时后，`mobileuse-daemon` 注销应用并释放对应资源，下次访问时重新发现。

## 4. 设备锁与命令调度

同一设备的 `tree`、`find`、`locate`、`eval` 与输入共用串行队列。[异步求值](architecture/runtime.md#运行时与资源释放)挂起时，应用可以继续处理事件，该设备的后续命令仍需等待。不同设备可并行。设备与应用发现、锁管理和 `logs` 可独立执行。日志命令开始时校验并续期一次，主动解锁同时取消原锁下的采集。目标选择见 [CLI 参数](../.agents/skills/mobileuse/SKILL.md#全局参数与环境变量)，调度取舍见 [ADR 0014](adr/0014-device-lock-and-command-execution.md)。

| 时机 | 对命令的影响 |
|---|---|
| 入队与出队 | 入队校验并续期一次，出队复核原锁。等待期间锁被替换或到期时，旧命令停止 |
| 应用发现 | `tree`、`find`、`locate` 找不到目标时才扫描。`eval`、编辑操作、限定应用或使用引用的输入主动扫描。取消一个调用不影响其他等待者 |
| 模拟器发现 | 设备刷新、端口扫描和同一 UDID 的进程查询分别共享。最后一个等待者退出时取消对应任务，下次调用可重新发起。已建立的会话保留，过期结果不能更新设备列表或注册会话 |
| 强制解锁 | 未指定设备时先刷新设备列表。等待期间请求被取消，刷新返回后也不会解锁 |
| 执行中自然到期 | 已开始的命令继续执行。新持有者的命令排在其后 |
| 主动解锁 | 取消原锁下的应用发现等待、源码定位、求值等待和输入。已发出的 `tree`、`find` 采集继续执行 |
| 输入已提交 | 取消时后端尝试释放触点或按键。取消编辑请求时，已经执行的操作不会撤销。即使调用方已收到状态未知的回执，设备队列仍等待清理结束。避免自动重发 |

## 验证与决策

[本地开发](development.md)介绍如何构建 CLI 并观察应用回调。平台实验记录见 [调研目录](research/)。

[架构决策记录](adr/)保留当时的方案和代价。查阅快照生命周期、输入几何和源码证据的旧决策时，先看 [ADR 0017 的替代关系](adr/0017-session-node-references.md#代价与替代关系)。术语见[术语表](../GLOSSARY.md)。
