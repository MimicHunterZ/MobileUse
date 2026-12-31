# 源码定位与代码求值

同一个按钮可以有三种关联信息。节点引用指向 SDK 会话中的控件，源码位置解释控件从何处创建，对象句柄指向一次求值返回的实例。列表项复用时，控件和创建位置都可能保持不变，绑定的数据已经更换，见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

## 目标与证据

| 入口 | `mobileuse-daemon` 如何确定目标 | SDK 或运行时如何复核 |
|---|---|---|
| [`locate @ref`](../../.agents/skills/mobileuse/references/locate.md) | [SnapshotQuery](../../packages/mobileuse-daemon/src/snapshot/snapshot-query.ts) 核对前台和会话，将外部编号换成该连接的 `localId` | 先确认原节点，再读取当前采集的标记或查询原对象。UIKit 创建栈中的应用地址交回开发机符号化 |
| [`eval @ref`](../../.agents/skills/mobileuse/references/eval.md#对象与线程) | [目标绑定](../../packages/mobileuse-daemon/src/eval/binding.ts) 从同一份会话映射取得 `localId` 和运行时归属 | 在宿主界面线程核对挂载与实例。没有独立原生实例的 SwiftUI 节点无法直接绑定到 Swift 对象 |
| `eval obj_…` | 查当前连接内登记的运行时 | 按对象身份查弱引用。原实例被回收后句柄失效 |
| 无目标的 `eval` | 按[运行时选择规则](../../.agents/skills/mobileuse/references/eval.md#选择运行时)检查参数、源码和应用能力，无需先采集 | 多个 Flutter 引擎同时活跃时需用节点或句柄确定引擎 |

[CLI](../../packages/cli/src/commands/eval.ts) 将内联或文件源码连同文件路径（如有）和绝对截止时间发给 `mobileuse-daemon`。[执行入口](../../packages/mobileuse-daemon/src/eval/execute.ts)在设备队列内主动发现并选择 SDK 会话，再按目标、后缀和应用能力核对运行时。即使没有目标也需要 SDK 会话。Android 原生和 iOS 异步求值通过 SDK 连接回传结果，受 [RPC 帧大小](../../protocol/schema/common.ts) 约束。

运行时编码器随结果单独报告本次签发或复用的句柄。`mobileuse-daemon` 只登记这份列表，业务对象返回的同名 `handle`、`type` 字段不会改变后续路由。源码标记和对象身份分别取证，缺少标记可返回 `unavailable`，原目标失效时不能改查同一行创建的另一实例。见 [ADR 0015](../adr/0015-source-location-evidence.md) 和 [ADR 0017](../adr/0017-session-node-references.md)。

## 源码定位的证据来源

[`ui.locate`](../../protocol/schema/ui.ts) 使用原连接的本地编号，SDK 复核原目标后按框架需要重读界面。SwiftUI、Flutter 从本次复核时取得的标记读取位置（`snapshot`）。Compose、View 和 UIKit 按原对象取证（`live`）。`mobileuse-daemon` 在请求前后检查应用前台状态，返回前复核会话和取消状态。定位不发布新快照或差异基线。对外字段和异常处理见 [locate](../../.agents/skills/mobileuse/references/locate.md)。

### Flutter

[Flutter Debug 插件](../../sdk/flutter/README.md)启用 Widget 创建追踪后，按 Element 层级由内向外收集目标自身和有创建位置的本地祖先。目标位置缺失时可从祖先开始，重复调用保留各自的层数。未开启追踪或没有可用位置时返回 `unavailable`。

例如查询按钮内的 `InkWell` 可以同时取得框架创建该节点的位置、外层按钮和商品卡片的应用调用位置。嵌入的原生子控件按所属平台取证。

### iOS 模拟器

[定位配置](../../sdk/ios/README.md#源码定位)决定有哪些证据可用。SwiftUI 取最近的带标记调用，框架内部节点可能继承外层调用。Storyboard 和 XIB 指向资源声明，同一声明可实例化多次。

UIKit 查询原对象首次构造时的应用栈帧，复用后仍会指向原构造位置。属性写入需要另行追踪，查外层 SwiftUI 声明需使用外层引用。

### Android

- **Compose** 在宿主[接入检查依赖](../../sdk/android/README.md#compose)后，由 SDK 在首次组合前启用检查信息。查询时匹配同一布局对象，从内向外收集具名调用，优先显示包哈希匹配宿主应用或 Activity 包的候选。多个节点可来自同一调用行，APK 记录的编译位置仍需对照本机源码和构建变体。
- **XML 源码** 使用 [Debug 构建插件](../../sdk/android/README.md#debug-xml-源码位置)打标后，API 24 起可优先读取 View 的有效来源标记。独立生成布局指向生成后的 XML。
- **XML 系统反查**：没有可信标记时，Android 10 / API 29 起查 View 的膨胀布局。当前资源配置可解析时附 APK 路径。仅当 ID 在该布局有唯一合适的控件声明时才附候选行。业务标签 `<tag>` 的键不参与控件匹配。包内编译行号可能与源码开标签不同，缺少 AAR 归属。API 24–28 在无可信标记时返回不可用。
- 动态创建且没有 XML 来源的 View、没有采集表的 Compose 或不支持的节点返回 `kind: unavailable` 并说明原因。不要求开启系统无障碍或连接源码调试器。

### Android XML 构建标记实现

宿主布局按 variant 源目录优先级选择。仓库 AAR 的坐标、归档路径和声明行来自原始依赖，打标使用 AGP 处理后的布局，保留 Jetifier 的 AndroidX 类名替换。插件按组件关联原始归档和 `android-exploded-aar`，无法唯一关联或开标签行发生变化时保留 AGP 的布局。插件逐文件扫描资源声明，不按 XML 文件大小排除布局或变体。

AAPT2 链接时附加 Debug overlay。宿主实际已有其他链接参数时传空 overlay，不改变这些参数或原资源。用于增量链接的摘要是合并 Manifest 的 XML 注释，安装 APK 不改变 Manifest 字段。构建插件与 SDK 需同步更新。SDK 使用 CRC32 检查标记内容，标记缺失、校验失败或与资源配置不符时按系统路径查询。

## 运行时与资源释放

三端都在片段完成后编码一次返回值。排队、编译、目标复核、执行和等待完成共用同一个截止时间。[ADR 0023](../adr/0023-async-eval.md) 记录了原生挂起函数、Swift 闭包重载与 Dart 异步闭包的选择依据。

**Android 原生。** CLI 的 [setup android](../../.agents/skills/mobileuse/references/setup-android.md) 优先复制开发机上匹配的 JAR，缺件一律先向 Maven Central 请求。仅 `kotlin-compiler-embeddable` 允许重定向，目标须为 `JetBrains/kotlin` 同版本 GitHub Release 中的同名 JAR，下一跳仅限该仓库的发布资产 CDN。下载失败不切换仓库。

每次安装独立暂存，按[固定清单](../../packages/mobileuse-daemon/src/eval/kotlin-jars.ts)逐一核对所有 JAR 的字节数和 SHA-256，全部通过后在同版本发布锁内复查并重命名。不同版本并存。守护进程按自己的主目录和指定版本逐次校验，缺件或损坏时在发送前失败，不下载、不搜索系统 Kotlin。仅补装文件不需要重启。

[Kotlin 片段编译](../../packages/mobileuse-daemon/src/eval/kotlin.ts)按 [ADR 0026](../adr/0026-android-kotlin-toolchain.md) 独立选择工具链，不随 [SDK 构建插件](../adr/0027-flutter-android-aar.md)或宿主 KGP 升级。片段只依赖[本机 Android 平台和指定标准库](../../packages/mobileuse-daemon/src/eval/toolchain.ts)。D8 用同一份标准库作类路径，只转换片段与辅助代码。业务类型通过[反射](../adr/0016-android-eval-platform-classpath.md)访问。

[EvalModule](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/EvalModule.kt) 在可调试进程内为每次执行创建独立的类加载器，父加载器来自应用。API 24–25 通过应用私有缓存加载 DEX；API 26 支持单个内存 DEX 缓冲区，多个内存 DEX 缓冲区需 API 27+。节点在主线程解析，切换到工作线程执行时，界面可能已变化。

[辅助函数](../../packages/mobileuse-daemon/src/eval/kotlin-helpers.ts)以独立文件提供 `EvalScope(app, self)`，避免用户 `import` 别名影响辅助代码。SDK 在原请求协程中执行片段。主线程模式在复核节点后直接进入片段，挂起时让出主线程，取消可传到支持取消的挂起点。`callSuspend` 向反射调用传递当前续体。跨线程操作使用主线程 `Handler` 与短生命周期工作线程，避免常驻线程池持有本次类加载器。

执行失败时，SDK 解包反射异常，过滤内部辅助栈帧，保留业务帧和 `Snippet.kt` 行号。守护进程用编译时的同一份 `LineMap` 将编译错误和运行期堆栈映回用户源码，遇到非平台包引用错误时提示类路径范围。

**iOS 模拟器原生。** 以下以绑定目标的求值为例。调试器附着后会暂停应用，SDK 此时无法正常响应 RPC。[短调试会话](../../packages/mobileuse-daemon/src/eval/ios.ts)将需要 SDK 配合的步骤安排在附着前后。

守护进程通过 [`xcrun --find lldb-dap`](../../packages/mobileuse-daemon/src/eval/lldb-dap.ts) 查找调试器。查找超时返回 `TIMEOUT` 和 `execution=not_started`。工具不可用时返回 `UNSUPPORTED`。查找失败后，下次求值会重新查找。

```mermaid
sequenceDiagram
    participant D as mobileuse-daemon
    participant S as 模拟器 SDK
    participant L as lldb-dap
    D->>D: 检查前台，解析 Swift 片段
    D->>S: runtime.resolve
    S-->>D: pinId 和目标地址
    D->>D: 暂停本连接心跳
    D->>L: 附着应用，选择主线程或工作线程栈帧
    D->>L: evaluate，编译片段并选择闭包重载
    alt 同步闭包
        L-->>D: 执行并返回结果缓冲区描述符
        D->>L: readMemory
        L-->>D: 结果缓冲区字节
    else 异步闭包
        L-->>D: ASYNC_VOID 或 ASYNC_VALUE
        D->>L: evaluate，在同一栈帧编译具名异步函数
        L->>S: 按 pinId 登记函数
        L-->>D: ASYNC
    end
    D->>L: disconnect，保留目标进程
    D->>D: 恢复心跳
    opt 已登记异步函数
        D->>S: runtime.execute(pinId)
        S-->>D: 等待完成后返回求值结果或错误
    end
    D->>S: runtime.release(pinId)
```

[MobileUseEvalBridge](../../sdk/ios/Sources/MobileUseTransport/MobileUseEvalBridge.swift) 的同步重载写出结果缓冲区，[DAP 客户端](../../packages/mobileuse-daemon/src/eval/lldb-dap.ts) 直接读取字节。异步重载只区分 `Void` 和有返回值的片段。[第二次求值](../../packages/mobileuse-daemon/src/eval/swift.ts) 将片段编译成 `@MainActor` 或 `@Sendable` 函数，登记到 [SessionObjects](../../sdk/ios/Sources/MobileUseTransport/SessionObjects.swift)。两次编译期间均不执行异步片段。

即使无目标，`runtime.resolve` 也签发一次性 `pinId`，此时省略地址。`runtime.execute` 在原会话内取出函数后执行，重复领取会失败。主线程模式在 `MainActor` 上恢复，工作线程模式允许在不同工作线程间切换。

登记成功后，守护进程先断开调试器、恢复心跳，再检查会话、前台状态和剩余时间。此时放弃执行可以确认片段未开始。若在收到重载选择结果前失去回执，同步代码可能已执行。清理时释放未领取的函数和目标引用，断连时清空会话。调试器的生命周期见 [ADR 0009](../adr/0009-mobileuse-daemon-managed-native-debugging.md)。

**Flutter。** 原生插件负责定位引擎和实例，`mobileuse-daemon` 通过短连接 Dart VM Service 执行，期间保持 SDK 心跳。外部调试器已提供编译服务时复用该服务，否则由开发机启动匹配版本的编译器。临时引用的消费与释放见 [Dart 执行流程](flutter.md#6-dart-代码执行eval)。

所有后端共享[设备队列](../architecture.md#4-设备锁与命令调度)。Android 支持后台求值，iOS 模拟器在访问原生调试器或 Dart VM Service 前均要求应用位于前台。取消等待后，已发出的操作仍可能继续执行。请求发出后无法确认结果时，按[执行状态](../../.agents/skills/mobileuse/references/eval.md#失败与取消)核实副作用，避免重复执行。

## 实验依据

[Android 编译与加载](../research/android-runtime-probe.md) · [iOS 调试器与对象生命周期](../research/ios-runtime-probe.md) · [Flutter 编译与调试协作](../research/flutter-runtime-probe.md) · [iOS 源码定位](../research/ios-source-location.md)
