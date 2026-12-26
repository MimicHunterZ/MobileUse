# MobileUse 系统架构

`mobileuse` 每次调用只执行一条命令。开发机上的 `mobileuse-daemon` 跨命令管理设备、应用连接、界面记录和设备锁内的日志。Debug SDK 在应用内读取框架对象，实际触摸和按键通过设备系统发送。这个分工允许 Agent 根据应用内的语义选择控件，同时经过系统正常的输入分发路径。

## 1. 进程与数据流

```mermaid
flowchart TB
    C["mobileuse CLI"] <-->|"Unix socket"| D["mobileuse-daemon · 目标选择与设备队列"]
    D <-->|"SDK 会话 · 查询与求值"| S["应用进程 · Debug SDK"]
    D -->|"设备输入"| B["adb 或模拟器 HID"]
    B --> O["系统输入分发"]
    O --> A["应用窗口"]
    S <-->|"主线程采集"| A
    S <-->|"按引擎请求子树"| F["Flutter 插件与 Dart isolate"]
    D -->|"保存完整界面"| P["开发机快照文件"]
    S -->|"按需写入探测标记"| L["平台日志"]
    L -->|"Android 设备日志 · iOS 统一日志"| D
    A -->|"iOS 显式启动的标准流"| T["mobileuse-console"]
    T --> D
```

[`mobileuse run`](../.agents/skills/mobileuse/references/run.md) 在独立的 Node.js 子进程中执行开发机脚本，纯计算无需启动 `mobileuse-daemon`。子进程按需建立并复用一条守护进程连接。脚本函数与普通命令共用参数校验、[命令执行](../packages/cli/src/execute.ts)和响应校验，每次请求单独计时。子进程通过 IPC 报告每次调用的开始、完成状态和脚本结果，父进程负责回收子进程，在异常退出时保留已知进度，并输出单个 JSON 信封。

项目类型检查根据 [CLI 命令定义](../packages/cli/src/definitions/commands.ts)核对[脚本接口](../packages/cli/src/code-mode/api.ts)。`output.format` 为 `input` 的命令由 `mobileuse.input` 提供，其余业务命令由 `mobileuse` 直接提供。新增业务命令时缺少对应函数会导致编译失败。用户脚本由 Node.js 擦除类型后直接执行，调用错误可能在前序操作完成后才出现。

以 `tree → find → tap @ref` 为例，三次调用共用设备锁和应用连接。首次查询后，`find` 会读取最新的完整树。按钮在搜索后移动时，点击前还要复核原实例并重新选点。发送完成后，`mobileuse-daemon` 尝试采集界面，与首次 `tree` 的记录比较。中间的搜索只展示局部，保留原基线。

| 需要解释的行为 | 机制 | 命令或接入 |
|---|---|---|
| 不同窗口和框架的节点如何合并，坐标如何换算 | [UI 快照](architecture/ui-snapshot.md) | [Android](../sdk/android/README.md) · [iOS](../sdk/ios/README.md) |
| 多引擎、混排与原生视图回挂 | [Flutter 引擎与通道](architecture/flutter.md) | [Flutter 接入](../sdk/flutter/README.md) |
| 完整文件里的节点为何没有显示在终端 | [展示压缩](architecture/tree-compression.md) | [tree](../.agents/skills/mobileuse/references/tree.md) |
| 哪些查询复用引用、写入文件或推进基线 | [实时节点查询](architecture/live-node-queries.md) | [操作回执与差异](../.agents/skills/mobileuse/SKILL.md#判断输入结果) |
| 从引用到落点，手势中断后如何释放 | [UI 操作](architecture/ui-input.md) | [输入失败回执](architecture/ui-input.md#输入失败回执) |
| 怎样确认采集就绪、回查输入后或崩溃前的记录 | [应用和系统日志](architecture/device-logs.md) | [logs](../.agents/skills/mobileuse/references/logs.md) · [logs export](../.agents/skills/mobileuse/references/logs-export.md) |
| 如何复核源码位置、绑定对象和选择运行时 | [源码定位与代码求值](architecture/runtime.md) | [locate](../.agents/skills/mobileuse/references/locate.md) · [eval](../.agents/skills/mobileuse/references/eval.md) |

## 2. 状态归属

| 作用域 | 维护者 | 生命周期 |
|---|---|---|
| 一次 CLI 调用 | [CLI 客户端](../packages/cli/src/daemon-client.ts) 与 [RPC 连接](../packages/rpc/src/connection.ts) | 每次 RPC 请求使用独立 UUID。超时后取消等待，迟到响应不会匹配下一次请求 |
| 一台设备 | [LockManager](../packages/mobileuse-daemon/src/lock-manager.ts) | 锁决定命令能否开始，设备队列串行执行。换锁后队列继续存在 |
| 一把设备锁 | [DeviceLogs](../packages/mobileuse-daemon/src/logs/device-logs.ts) | 订阅、已选来源、内存记录和等待读者随锁释放。应用断连后仍可用原游标回查 |
| 一台设备上的一个应用 | [Registry](../packages/mobileuse-daemon/src/session/registry.ts) 与 [SnapshotStore](../packages/mobileuse-daemon/src/snapshot/snapshot-store.ts) | 同一应用的多个进程共享对外编号进度和快照目录。`mobileuse-daemon` 重启后重置内存计数，旧文件仍可离线查看 |
| 一个应用进程的一次 SDK 连接 | [AppLink](../packages/mobileuse-daemon/src/session/app-link.ts)、SDK 注册表和 `mobileuse-daemon` | 会话持有能力声明、引用映射、对象句柄和差异基线。断连时释放，重连后重新建立 |
| 一次采集 | [SDK 采集内核](architecture/ui-snapshot.md#2-采集内核) | 原生窗口与框架子树在应用内合并。不同框架可能在不同帧采样，合并完成后冻结记录 |

### 协议与扩展边界

CLI 和应用分别与 `mobileuse-daemon` 建立连接。两条链路共用 [RPC](../protocol/schema/rpc.ts)，面向不同调用方。[守护进程契约](../protocol/schema/daemon.ts)处理设备选择、锁、展示和回执。SDK 接收原连接内的目标，返回框架证据。协议升级步骤见 [协议升级与重启](../.agents/skills/mobileuse/references/daemon-stop.md)。

- **跨端协议**由 [schema](../protocol/schema/) 定义，TypeScript 直接使用。原生协议模型供服务和采集器共享，传输层负责帧、编解码、分发和取消。Flutter 插件在桥接层转换 Dart 数据。设计依据见 [ADR 0020](adr/0020-protocol-module-boundaries.md)。
- **[框架接入](adr/0004-build-only-integration.md)** 由 `NodeProvider` 接管子树，`NodeAdapter` 补充现有节点。[通用能力](adr/0006-control-capabilities.md)依据控件语义判断，通用字段与宿主扩展的分界见 [ADR 0019](adr/0019-node-metadata.md)。例如新增混排框架时，宿主 SDK 负责挂载位置和坐标，`mobileuse-daemon` 沿用统一选点和展示逻辑。
- **运行时接入**按连接声明能力。纯原生构建无需 Flutter 依赖，插件注册后才提供 Dart 目标解析和释放。业务对象通过求值结果和句柄传递，避免将业务类型加入通用树协议。

## 3. 发现与会话

`mobileuse` 通过 `$MOBILEUSE_HOME/daemon.sock` 连接守护进程，默认目录为 `~/.mobileuse`，权限为 `0700`。客户端用启动锁协调并发启动。发现设备和建立应用连接是两个步骤，申请设备锁无需先连接应用。

| 平台 | 设备发现 | 应用连接与归属校验 |
|---|---|---|
| Android | [AdbBackend](../packages/mobileuse-daemon/src/discovery/adb-backend.ts) 按 `adb track-devices -l` 的完整列表更新。缺少有效 `transport_id` 的记录不登记，也不沿用旧连接 | 按需从 `/proc/net/unix` 找到 `localabstract:mobileuse_<pid>`，转发至本地 Unix 套接字。`mobileuse-daemon` 核对平台和 PID，SDK 只接受 shell 或 root 对端 |
| iOS 模拟器 | [SimctlBackend](../packages/mobileuse-daemon/src/discovery/simctl-backend.ts) 按 UDID 登记已启动的模拟器 | [SimulatorServer](../sdk/ios/Sources/MobileUseTransport/SimulatorServer.swift) 监听本机回环端口。同机模拟器共享地址，`AppLink` 按端点去重，再按握手中的 UDID、应用标识和 PID 与模拟器进程列表核对 |

[AdbForwards](../packages/mobileuse-daemon/src/discovery/adb-forwards.ts) 在 `$MOBILEUSE_HOME` 记录转发归属。SDK 套接字转发随会话释放，Dart VM Service 临时 TCP 转发随求值释放。Unix 转发先登记再创建，动态 TCP 端口分配后立即登记，登记失败时撤销转发。守护进程异常退出后，同目录的新进程仅回收登记进程已退出且设备、本地地址和远端目标仍匹配的映射。进程号仍在使用或 adb 不可用时保留记录，供下次启动重试。

### 建立与断开

[协议版本](../protocol/schema/common.ts)使用独立于软件发布版本的整数，发生不兼容变更时递增。两条链路握手都要求版本相等。应用扫描只向当前请求报告已核实归属的协议冲突，不将被拒绝的进程登记为会话。CLI 的处理方式见 [apps](../.agents/skills/mobileuse/references/apps.md)。

SDK 在 [`session.hello`](../protocol/schema/session.ts) 中报告应用、前台状态和模块能力。`mobileuse-daemon` 核对版本与归属，通过后先发送 `session.welcome`，再为前台会话启动心跳。选择日志目标后可沿用该连接发送 [`logs.probe`](architecture/device-logs.md#采集和就绪)。Android 和 iOS SDK 等待握手时只接受版本匹配的 `session.welcome` 或拒绝连接的 `session.reject`。提前到达的心跳、请求、取消消息和握手后的重复握手都会导致断连。命令所需能力缺失时返回 `UNSUPPORTED`。握手中的屏幕参数只用于初始化，采集时重新读取。

Android 依据已启动且未停止的 Activity 判断前台，iOS 依据应用激活与失活通知更新。界面查询、源码定位和限定应用的输入要求前台。Android 输入还要核对焦点窗口，例如系统权限框出现时，应用可以仍在前台但已失去焦点。

后台或 iOS 原生调试器附着期间暂停心跳计时，连接关闭仍然生效。SDK 同时只保留一个活跃会话。另一个守护进程连接同一应用时会替换旧会话。断连或心跳超时后，`mobileuse-daemon` 注销应用并释放对应资源，下次访问时重新发现。

## 4. 设备锁与命令调度

同一设备的 `tree`、`find`、`locate`、`eval`、输入、`logs --launch` 与 `logs --clear` 共用串行队列。[异步求值](architecture/runtime.md#运行时与资源释放)挂起时，应用可以继续处理事件，该设备的后续命令仍需等待。不同设备可并行。设备与应用发现、锁管理可独立执行。目标选择见 [CLI 参数](../.agents/skills/mobileuse/SKILL.md#全局参数与环境变量)，调度取舍见 [ADR 0014](adr/0014-device-lock-and-command-execution.md)。

| 时机 | 对命令的影响 |
|---|---|
| 入队与出队 | 入队校验并续期一次，出队复核原锁。等待期间锁被替换或到期时，旧命令停止 |
| 应用发现 | 查询找不到目标时扫描，限定应用或使用引用的输入主动扫描。取消一个调用不影响仍在等待的其他调用 |
| 模拟器发现 | 设备刷新、端口扫描和同一 UDID 的进程查询分别共享。最后一个等待者退出时取消对应任务，下次调用可重新发起。已建立的会话保留，过期结果不能更新设备列表或注册会话 |
| 强制解锁 | 未指定设备时先刷新设备列表。等待期间请求被取消，刷新返回后也不会解锁 |
| 日志查询 | 队列外登记与等待。首次请求续期一次，采集进程和持续跟随不续锁 |
| 执行中自然到期 | 已开始的命令继续执行。新持有者的命令排在其后 |
| 主动解锁 | 取消原锁下的应用发现等待、源码定位、求值等待和输入。已发出的 `tree`、`find` 采集继续执行 |
| 输入已提交 | 取消时后端尝试释放触点或按键。即使调用方已收到状态未知的回执，设备队列仍等待清理结束。避免自动重发 |

## 验证与决策

[设备验收](../e2e/README.md)用真实 CLI 和 Debug 应用核对界面、落点及应用回调。[离线报告](../e2e/README.md#报告与失败排查)从同一份完整 JSON 生成展示结果，可对照采集时的截图与引用。平台实验记录见 [调研目录](research/)。

[架构决策记录](adr/)保留当时的方案和代价。查阅快照生命周期、输入几何和源码证据的旧决策时，先看 [ADR 0017 的替代关系](adr/0017-session-node-references.md#代价与替代关系)。术语见[术语表](../GLOSSARY.md)。
