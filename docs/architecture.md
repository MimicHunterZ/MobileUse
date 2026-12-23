# MobileUse 架构

MobileUse 在开发机上运行 `muse` 和 `mused`，通过 adb 连接 Android 设备或模拟器。当前支持 Android 与 macOS 上的 iOS 模拟器按节点引用或屏幕坐标点击、双击、长按、滑动和拖动，支持在两端 Debug 应用内[执行原生及 Flutter Dart 代码片段](commands/eval.md)，并支持读取 Android（View、Compose、Flutter）和 iOS 模拟器（UIKit、[SwiftUI 及混排页面](architecture/ui-snapshot.md#swiftui)、通过 `mobileuse_flutter` 接入的 [Flutter 页面](architecture/flutter.md)）的 UI 快照。

本文区分已实现的系统边界和已接受、尚待实现的变更。[UI 操作规格 #39](https://github.com/MimicHunterZ/MobileUse/issues/39) 及其子任务跟踪交付进度。下文的进程图以当前 Android 只读链路为例。

| 需要了解 | 入口 |
|---|---|
| 采集时序、节点模型、窗口、混排、坐标和引用 | [UI 快照架构](architecture/ui-snapshot.md) |
| 引擎就绪、Dart 采集、PlatformView 回挂与 Dart eval | [Flutter 架构](architecture/flutter.md) |
| 展示树归约、分组与文本去重 | [单次快照压缩](architecture/tree-compression.md) |
| 参数、文件与错误 | [CLI 规范](cli.md)、[tree 命令契约](commands/tree.md) |
| 实时定位、统一选点、设备输入与命中观测 | [UI 操作架构](architecture/ui-input.md)、[三端实验](research/ui-input.md) |
| 会话内复用引用和操作后差异 | [ADR 0017](adr/0017-session-node-references.md)、[实时节点查询](architecture/live-node-queries.md)、[跨更新识别实验](research/live-target-resolution.md) |
| SwiftUI 实例跟踪 | [ADR 0018](adr/0018-swiftui-attributegraph-identity.md)、[单次采集与验收](research/swiftui-attributegraph.md) |
| 协议模型与 SDK 模块分层 | [ADR 0019](adr/0019-node-metadata.md)、[ADR 0020](adr/0020-protocol-module-boundaries.md) |
| 方案取舍和实验依据 | [架构决策](adr/)、[Flutter 调研](research/flutter.md)、[快照展示压缩调研](research/tree-output.md)、[iOS 源码定位调研](research/ios-source-location.md)、[Android 对象探针实验](research/android-runtime-probe.md)、[iOS 对象探针实验](research/ios-runtime-probe.md)、[Flutter 对象探针实验](research/flutter-runtime-probe.md) |

## 1. 进程与职责

```mermaid
flowchart TB
    CLI["muse CLI"] -->|"Unix socket"| D
    subgraph Daemon["开发机 · mused"]
        D["命令调度"] --> L["设备锁与队列"]
        D --> R["Registry"]
        R --> S["SnapshotStore（每个 App 一份）"]
        S --> FRef["RefSpace"]
        D --> T["树展示与搜索"]
        D --> A["AppLink"]
    end
    A -->|"adb 转发"| SDK
    subgraph Android["Android App 进程"]
        SDK["mobileuse-transport（传输与 RPC 分发）"] --> U["UiModule（UiService）"]
        U --> V["ViewProvider"]
        V --> C["ComposeProvider"]
        V --> F["FlutterProvider"]
        F <-->|"MethodChannel"| I["Dart 采集器"]
    end
```

- **`muse`**：每次调用启动短进程，解析命令并输出结果。常规命令使用 JSON 信封，`tree` 和 [UI 输入命令](commands/input-result.md)成功时默认输出紧凑文本。
- **`mused`** 跨命令维护连接、设备锁、引用映射与差异基线，处理通用树查询、压缩、落盘与搜索。框架差异留在 SDK。
- **App SDK**：随 Debug 构建接入，在应用进程内读取窗口、视图与框架子树并返回单次 `ui.getTree` 结果。Android 在采集时返回裁剪、覆盖和变换证据。接入边界见 [ADR 0004](adr/0004-build-only-integration.md)，控件能力推导见 [ADR 0006](adr/0006-control-capabilities.md)。

### UI 操作

[ADR 0017](adr/0017-session-node-references.md) 将节点引用绑定到原目标和 SDK 会话。全文使用同一套引用，界面记录独立保存。

[UI 操作架构](architecture/ui-input.md)沿用设备锁和应用连接。[点击](commands/tap.md)、[双击](commands/doubletap.md)、[长按](commands/longpress.md)、[滑动](commands/swipe.md)、[拖动](commands/drag.md)和[设备按键](commands/key.md)由 `mused` 按设备平台交给 adb 或 iOS 模拟器 Indigo HID 辅助程序发送。[ADR 0012](adr/0012-reference-tap-occlusion.md) 规定普通控件遮挡只影响落点偏好。

`InputRouter` 通过 [LiveResolver](../packages/mused/src/input/live-resolver.ts) 一次查询手势目标的实时几何，结合设备约束统一选点。显式坐标绕过引用解析。输入完成后，有目标应用且可采集时再读一次完整界面，返回[变化或全局树](commands/input-result.md#操作后的界面)。

操作不依赖业务调试会话。对象查改见 [ADR 0008](adr/0008-drop-embedded-js-engine.md)，[源码定位](commands/locate.md)的证据来源与引用有效期见 [ADR 0017](adr/0017-session-node-references.md)，分级策略和运行态事件流见 [#35](https://github.com/MimicHunterZ/MobileUse/issues/35)，自动放行断点见 [ADR 0009](adr/0009-mused-managed-native-debugging.md)。[UI 预览](adr/0010-native-hot-execution-over-script-preview.md)仍为提案。

### 原生代码执行

[`muse eval`](commands/eval.md) 在 CLI 读取片段，按设备锁排队。[`mused`](../packages/mused/src/eval/execute.ts) 确认应用和执行能力，按需将引用换算成原 SDK 连接内的节点编号。无绑定执行不依赖已有快照。

- **Android**：开发机自动查找[本机工具链](../sdk/android/README.md#kotlin-片段编译)，每次单独调用 Kotlin 编译器和 D8，编译类路径仅包含 Android 平台 API 和 Kotlin 标准库（[ADR 0016](adr/0016-android-eval-platform-classpath.md)）。[EvalModule](../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/EvalModule.kt) 实现 `EvalService`，在可调试应用中创建独立的内存类加载器（父加载器为应用类加载器），在主线程解析节点，按请求线程执行片段并通过 `EvalEncoder` 产出强类型 `EvalData`。每个 [RPC 会话](../sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/RpcRouter.kt) 独立保存对象弱引用，按实例身份分配句柄。
- **iOS 模拟器**：遵循 [ADR 0009](adr/0009-mused-managed-native-debugging.md) 采用三段式短调试会话（实验依据见 [iOS 对象探针实验](research/ios-runtime-probe.md)）。附着前，`mused` 核对应用处于前台，通过 [`swift.ts`](../packages/mused/src/eval/swift.ts) 解析片段并通过 `runtime.resolve` 对节点引用在主线程校验、对对象句柄在会话对象锁下校验，同时临时强引用钉住目标实例并取得内存地址；附着期间，[`ios.ts`](../packages/mused/src/eval/ios.ts) 暂停该连接的心跳计时，通过 [`lldb-dap.ts`](../packages/mused/src/eval/lldb-dap.ts) 调用 `xcrun lldb-dap` 附着目标进程，选取宿主主线程 Swift 栈帧或 SDK 常驻工作线程栈帧求值，由 [MobileUseEvalBridge](../sdk/ios/Sources/MobileUseTransport/MobileUseEvalBridge.swift) 在进程内经 `EvalEncoder` 生成 `EvalData` 并由 `MobileUseTransport` 内部编码器写入 UTF-8 JSON 缓冲区，再经 DAP `readMemory` 直读字节；`finally` 中调用不终止目标进程的 `disconnect`、恢复心跳，并通过 `runtime.release` 释放钉住引用。
- **Flutter（Android 与 iOS 模拟器双宿主）**：作为可插拔辅助运行时接入，Android 与 iOS 核心 SDK 仅定义零 Flutter 依赖的 `FlutterEvalService` SPI，仅当宿主注册 `mobileuse_flutter` 时才在 `session.hello` 的 `runtime` 模块中动态宣告 `flutterResolve` 与 `flutterRelease`（实现细节见 [Flutter Dart 代码执行](architecture/flutter.md#6-dart-代码执行eval)，实验依据见 [Flutter 对象探针实验](research/flutter-runtime-probe.md)）。[`execute.ts`](../packages/mused/src/eval/execute.ts) 按显式 `--runtime`、目标归属（Flutter `@ref` / 会话签发 `obj_…`）、源文件后缀与能力面路由；[`flutter.ts`](../packages/mused/src/eval/flutter.ts) 通过短连接 Dart VM Service 执行（不暂停 `AppLink` 心跳），建连前探测 HTTP `302` 跟随 DDS，建连后订阅 `Service` 流判定协同复用外部 `flutter run` / `flutter attach` 或独立启动匹配版本的本机 `frontend_server`（基于已安装包的 `kernel_blob.bin` 与合成 `package_config.json`，无需宿主源码）。iOS 模拟器在发起解析与端口访问前强校验前台状态，Android 支持后台求值并通过 `AdbForwards` 管理临时 TCP 转发。

三个运行时的编码器在写出对象句柄时同步登记本次返回的句柄，包括复用的句柄。`mused` 只依据 SDK 随结果提供的句柄列表记录当前连接内的运行时归属。普通映射即使包含同名的 `handle` 和 `type` 字段也不参与路由。该列表仅在内部传输，CLI 输出保留原求值内容。

取消会中止编译、附着或等待；求值请求发出后无法确认结果时，调用方收到执行状态未知的回执。各层均不自动重发。

## 2. 模块边界与工作区

代码划分为三部分：`protocol/`（以 TypeBox schema 为单一真源，分别生成纯强类型 Kotlin/Swift DTO、`transport` 内部 Wire 编解码器与 RPC 分发器、以及 Android/iOS/Dart Flutter 桥接编解码器，见 [ADR 0020](adr/0020-protocol-module-boundaries.md)）、`packages/`（`protocol`、`rpc`、`mused`、`cli`）和 `sdk/`（`android`、`flutter`、`ios`），另有 [设备验收](../e2e/README.md)统一调度示例构建、CLI 验证与报告生成。各包坐标、构建脚本与依赖清单以 [package.json](../package.json)、[settings.gradle.kts](../sdk/android/settings.gradle.kts)、[Package.swift](../Package.swift) 和 [pubspec.yaml](../sdk/flutter/mobileuse_flutter/pubspec.yaml) 为准，模块分层与公开入口边界由 [check-layers.ts](../scripts/check-layers.ts) 强制校验。

## 3. 通信与发现

CLI 与 SDK 分别通过 [RPC](../protocol/schema/rpc.ts) 连接 `mused`，共用[协议限制](../protocol/schema/common.ts)。[RPC 连接](../packages/rpc/src/connection.ts) 为每次发出的请求生成新的 UUID，调用方无法指定编号。取消或超时后，迟到的响应不会匹配后续请求。TypeScript 直接使用 [schema](../protocol/schema/) 校验消息，Kotlin 和 Swift 使用生成的协议类型。

- **CLI ↔ `mused`**：通过 `$MUSE_HOME/mused.sock`（默认 `~/.mobileuse`，权限 `0700`）通信。[客户端](../packages/cli/src/daemon-client.ts) 用启动锁避免并发拉起多个守护进程。双方在握手时核对协议版本，不一致时返回 `PROTOCOL_MISMATCH` 并停止本次调用。`mused` 按[方法契约](../protocol/schema/daemon.ts)校验请求参数。CLI 按方法契约校验响应，核对协议版本、指定设备、普通解锁的锁编号、树格式与输入回执。JSON 树只检查外层字段和数组类型，避免重复遍历节点。RPC 区分远端错误响应与本地传输失败，CLI 结合输入请求的写入进度判断[输入失败回执](cli.md#输入失败回执)。
- **Android 发现**　[AdbBackend](../packages/mused/src/discovery/adb-backend.ts) 按 `adb track-devices -l` 的完整列表更新设备，缺少有效 `transport_id` 的记录不予登记，也不沿用该设备的旧记录。Android 输入通过 `adb -t` 指定连接，提交前发现设备离线或连接编号变化就停止。独立监听进程在与 `mused` 的 IPC 连接断开时终止自己启动的 adb 子进程。[AppLink](../packages/mused/src/session/app-link.ts) 按需扫描 `/proc/net/unix`，通过 adb 将独立的本地 Unix 套接字转发到设备的 `localabstract:mobileuse_<pid>`。SDK 校验对端 uid 为 shell 或 root。
- **转发归属**　[AdbForwards](../packages/mused/src/discovery/adb-forwards.ts) 统一管理 SDK Unix 套接字转发与 Flutter VM Service 临时 TCP 转发（`tcp:0 -> tcp:<port>`），将进程号、设备序列号、本地地址标识和远端目标登记在 `$MUSE_HOME` 下：Unix 转发在创建前登记，TCP 转发由 `tcp:0` 动态分配本地端口后立即登记（写记录失败时立即执行 `--remove` 回滚）。会话或单次求值结束时释放对应转发。异常退出后，同一目录启动的守护进程回收遗留转发。只有登记进程已退出，且设备、本地地址和远端目标均与 adb 当前映射一致时，才会删除遗留转发。进程号仍在使用或 adb 不可用时保留记录，供下次启动重试。
- **iOS 模拟器发现（macOS）**：[SimctlBackend](../packages/mused/src/discovery/simctl-backend.ts) 按需读取 `xcrun simctl list --json`，按 UDID 登记 `Booted` 模拟器（设备型号取自设备类型、系统版本取自运行时）。并发查询共享同一次读取；`AppLink` 分别维护 Android 与 iOS 列表后合并更新 Registry。
- **目标标识**：设备与应用组成 `<deviceId>/<appId>`，多进程时追加 `:<pid>`。App 连接生命周期与快照编号进度分开管理。

### 会话、能力与取消

- **握手与能力检查**：SDK 发起 [`session.hello`](../protocol/schema/session.ts)。`mused` 核对版本与归属，通过后先发送 `session.welcome`，再为前台会话启动心跳。核验不通过时回复 `session.reject` 并关闭会话。Android 和 iOS SDK 等待握手时只接受版本匹配的 `session.welcome` 或拒绝连接的 `session.reject`。提前到达的心跳、请求、取消消息和握手后的重复握手都会导致断连。调用前检查 `modules`，缺少目标能力时返回 `UNSUPPORTED`。握手 `screen` 仅为初始值，每次 `ui.getTree` 都会重读实时屏幕参数。
- **前台状态**　握手携带 `foreground`，之后由 SDK 通过 `session.foreground` 更新。Android 根据已启动且未停止的 Activity 数量判断，iOS 模拟器根据应用激活与失活通知判断。两端共用 [`mused` 的前台检查](../packages/mused/src/session/registry.ts)。所有树查询、源码定位、限定应用的输入以及 iOS 原生和 Flutter `eval` 要求前台。
- **窗口焦点**　Android 每次采集都返回 `screen.hasWindowFocus`，iOS 省略该字段。Android 发送限定应用的输入前还核对焦点窗口。
- **心跳与会话抢占**　前台时 `mused` 定期发送 `ping`，SDK 回复 `pong`。后台进程或正处于 `lldb-dap` 短会话挂起期的 iOS 进程无法回复 `ping`，`mused` 暂停心跳并取消已发心跳的超时计时，回到前台或断开调试会话后恢复计时。连接关闭事件始终生效。SDK 仅维持单个活跃会话，新连接会替换旧会话；心跳超时或断连时，`mused` 清理注册信息与对应的 adb 转发并释放对应会话的引用、对象句柄和基线，下次访问时重新发现应用。
- **请求取消与错误映射**：CLI 超时时由 RPC 层发送取消消息；Ctrl+C 退出 CLI 后，`mused` 在连接关闭时取消该连接上未完成的请求（取消时机对 `@ref` 的影响见 [tree 命令契约](commands/tree.md#2-引用与文件)）。SDK 方法名采用 `<module>.<method>`，[协议错误码](../protocol/schema/common.ts) 经 [exit-codes.ts](../packages/cli/src/exit-codes.ts) 映射为 CLI 退出码，详见 [CLI 规范](cli.md)。

## 4. 设备锁与命令调度

[设备锁](../GLOSSARY.md#设备与命令)绑定整台设备，应用由[命令参数或环境变量](cli.md#2-全局参数与环境变量)选择。[LockManager](../packages/mused/src/lock-manager.ts) 按设备串行调度快照查询、原生代码执行与输入，不同设备可并行。设备发现、应用发现与锁管理命令可以独立执行。申请已被占用的设备锁时返回 `DEVICE_BUSY` 并附带持有者信息。解锁不撤销 `tree` 和 `find` 已发给 SDK 的采集请求。

按 [ADR 0014](adr/0014-device-lock-and-command-execution.md)，`lock` 只发现设备，授予锁前检查取消状态。受锁保护的命令入队时校验并续期，出队时复核原锁，不重复续期。锁自然到期不打断已开始的命令。主动解锁会取消原锁下的应用发现等待、源码定位、原生代码执行等待和输入，包括手势定位和操作后采集。已提交的输入须等后端清理结束，下一条命令才能执行。未指定设备的 `unlock --force` 先刷新设备列表。等待期间请求被取消，刷新返回后也不会解锁。

[AppLink](../packages/mused/src/session/app-link.ts) 共享正在进行的扫描。[快照查询](../packages/mused/src/snapshot/snapshot-query.ts) 找不到目标时才扫描，[输入](../packages/mused/src/input/input-router.ts) 在指定应用或使用引用时主动扫描。命令取消时独立退出等待，让出设备队列，扫描继续供其他请求使用。在 iOS 模拟器上，设备刷新、端口扫描和同一 UDID 的进程查询分别共享。最后一个等待者退出时取消对应任务，下次调用可重新发起。已建立的会话保留，过期结果不能更新设备列表或注册会话。

## 5. Android SDK

| 模块 | 职责 |
|---|---|
| `mobileuse-protocol` | 生成的纯强类型 Kotlin DTO、协议常量、`HostExtensions` / `ExtValue` 与 `EvalData`（不含 JSON 编解码与 RPC 信封） |
| `mobileuse-core` | 强类型服务契约（`UiService`、`EvalService`、`FlutterEvalService`）、主线程调度、节点注册表、`SessionObjects`、`NodeProvider` / `NodeAdapter` SPI 与 `NodeAdapterRunner` |
| `mobileuse-transport` | 本地套接字传输、RPC 会话与超时取消、内部生成的 `GeneratedWireCodec` 与 `GeneratedDispatcher`（编解码全部收口为 `internal`，对外仅暴露 `MobileUseTransport.start`） |
| `mobileuse-sdk` | AndroidX Startup、窗口枚举、View 与无障碍节点、`UiModule`（`UiService`）、`EvalModule`（`EvalService`）与 `EvalEncoder`（产出 `EvalData`） |
| `mobileuse-compose` | 可选的未合并语义树采集和 `AndroidView` 回挂 |
| `mobileuse-flutter` | `FlutterView` 识别、引擎通道、内部生成的 Flutter 桥接解码器、子树回填、`PlatformView` 回挂与 `FlutterEvalService` SPI 实现 |
| `mobileuse_flutter` | Flutter 开发依赖，集成 Android Debug 源码并注册 Dart 采集器与求值桥接（通道编码私有封装于生成桥接层内） |

原生宿主通过 `debugImplementation` 接入（Compose 按需加入，见 [Android 示例](../demos/android/build.gradle.kts)），Flutter 宿主通过[单个开发依赖](../sdk/flutter/README.md)接入，均要求 Android API 24+。内置服务在初始化时注入 `mobileuse-transport`，宿主扩展点统一为 `NodeProvider`（接管框架子树）与 `NodeAdapter`（通过 `NodeMetadataBuilder` 与 `NodeAdapterRunner` 写入描述字段与 `HostExtensions`）；同步遍历与异步回填共享节点模型和编号并在单次请求内完成拼接，协程生命周期管理见 [ADR 0005](adr/0005-sdk-subtree-assembly.md) 与 [ADR 0007](adr/0007-android-coroutines-rpc-lifecycle.md)，四层模块隔离见 [ADR 0020](adr/0020-protocol-module-boundaries.md)。

## 6. iOS SDK

| 模块 | 职责 |
|---|---|
| `MobileUseProtocol` | 生成的纯强类型 Swift DTO、协议常量、`HostExtensions` / `ExtValue` 与 `EvalData`（不含 `Codable`、JSON 编解码与 RPC 信封） |
| `MobileUseRuntime` | ObjC `+load` 自动初始化、在应用入口前启用 SwiftUI 调试记录、提供 AttributeGraph 迭代器布局与 Swift 调用约定桥接 |
| `MobileUseCore` | 强类型 `UiService` / `FlutterEvalService` 契约、`NodeRegistry`、`CaptureError`、跨框架 `NodeProvider` / `NodeAdapter` SPI 与 `NodeAdapterRunner` |
| `MobileUseTransport` | 模拟器 TCP 服务（`SimulatorServer`）、RPC 会话与超时取消、内部生成的 `GeneratedWireCodec` 与 `GeneratedDispatcher`、`SessionObjects`、`EvalEncoder` 与 `MobileUseEvalBridge`（iOS + macOS 兼容，编解码实现均为 `internal`） |
| `MobileUseUIKit` | UIKit 窗口/页面/控件/无障碍采集、遮挡推断、内置 `SwiftUIProvider` 与 `UIKitUiService` |
| `MobileUse` | 薄聚合接入产物，启动 `SimulatorServer`、注入 `UIKitUiService` 并桥接前后台与键盘生命周期（不重导出 `MobileUseProtocol`） |

[原生 Debug 宿主](../sdk/ios/README.md)通过 SwiftPM 链接 `MobileUse`，由 [MobileUseRuntime.m](../sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m) 的 ObjC `+load` 在应用入口前启用 SwiftUI 调试记录（已有记录配置由宿主决定，Release 不链接 SDK）。`MobileUseUIKit` 默认注册 `SwiftUIProvider`，通过 `registerProvider` / `registerAdapter` 扩展其他框架与自定义 `UIView`，自定义扩展属性由 `HostExtensions` 与 `NodeAdapterRunner` 统一承载。

[Flutter 宿主](../sdk/flutter/README.md)通过 `mobileuse_flutter` 接入，SwiftPM 构建依赖仓库根包，CocoaPods 构建将原生 SDK 与桥接源码编入同一 Pod（兼容动态与静态链接），共用 [FlutterProvider](architecture/flutter.md#5-ios-回填) 与模块内部生成的 Flutter 桥接解码器，并通过 `SnapshotContext.deferReply` 回填各引擎子树。

[源码定位](commands/locate.md)使用会话引用。`SimulatorSession` 在请求成功后发布当前绑定，取消、超时和迟到响应无法替换有效记录。SwiftUI 按宿主与运行时证据核对原节点，从本次采集读取作用域内的源码标记。UIKit 通过弱引用查询原对象，按需将创建栈中的应用地址交给 `mused` 在本机符号化。

应用激活后，[SimulatorServer](../sdk/ios/Sources/MobileUseTransport/SimulatorServer.swift) 在 `127.0.0.1` 上依次监听[协议定义](../protocol/schema/common.ts)的端口区间 `27100`–`27119`，退到后台时保留监听器和已有会话，在串行队列上处理分帧与心跳并由新连接替换旧会话。因同机模拟器共享回环地址，`AppLink` 按本机端点去重并在收到 `session.hello` 后核对平台、`simulatorUdid` 与目标模拟器的 `launchctl list`（应用标识及 PID），匹配后才回复 `session.welcome` 并登记会话。

## 7. 快照与验证

[快照生命周期](architecture/ui-snapshot.md#6-引用与快照生命周期)由 `SnapshotStore` 管理。`tree`、`tree @ref` 和 `find` 每次查询当前完整界面，只有全局 `tree` 和操作后界面参与[基线更新](architecture/live-node-queries.md)。节点保留规则见 [ADR 0002](adr/0002-tree-output-and-offscreen-nodes.md) 和 [ADR 0003](adr/0003-preserve-ui-node-structure.md)。

静态检查、代码生成校验、分层/能力规则与各端自动化测试入口见 [AGENTS.md](../AGENTS.md) 与 [CI 配置](../.github/workflows/ci.yml)。补充说明：

- [守护进程契约测试](../packages/cli/src/e2e.test.ts)通过 Unix socket 逐一验证方法和返回值；Android 测试从服务注册项加载模块并验证普通与流式分发，iOS 测试通过 TCP 握手读取声明的方法并发起请求。
- [Android 与 Flutter 设备端到端用例](../e2e/README.md)和 [iOS 双版本验收](research/ios-validation.md#双版本快照报告)通过真实 CLI 和 Debug App 验证行为；iOS 15.0 模拟器与真机目标仅作编译验证，运行覆盖与开销见[交付记录](research/ios-performance.md)。
- [离线报告生成器](../e2e/review.ts)校验采集时的 YAML 与完整 JSON，再用 `mused` 从该份完整 JSON 生成紧凑文本和压缩 YAML。报告默认显示紧凑文本，两种视图共用原有节点引用和设备截图。
