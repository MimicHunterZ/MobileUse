# 源码定位与代码求值

同一个按钮可以有三种关联信息。节点引用指向 SDK 会话中的控件，源码位置解释控件从何处创建，对象句柄指向一次求值返回的实例。列表项复用时，控件和创建位置都可能保持不变，绑定的数据已经更换。

## 目标与证据

| 入口 | `mused` 如何确定目标 | SDK 或运行时如何复核 |
|---|---|---|
| [`locate @ref`](../commands/locate.md) | [SnapshotQuery](../../packages/mused/src/snapshot/snapshot-query.ts) 核对前台和会话，将外部编号换成该连接的 `localId` | 先确认原节点，再读取当前采集的标记或查询原对象。UIKit 创建栈中的应用地址交回开发机符号化 |
| [`eval @ref`](../commands/eval.md#对象与线程) | [执行入口](../../packages/mused/src/eval/execute.ts) 从同一份绑定取得 `localId` 和运行时归属 | 在宿主界面线程核对挂载与实例。没有独立原生实例的 SwiftUI 节点无法直接绑定到 Swift 对象 |
| `eval obj_…` | 查当前连接内登记的运行时 | 按对象身份查弱引用。原实例被回收后句柄失效 |
| 无目标的 `eval` | 按[运行时选择规则](../commands/eval.md#多运行时路由)检查参数、源码和应用能力，无需先采集 | 多个 Flutter 引擎同时活跃时需用节点或句柄确定引擎 |

运行时编码器随结果单独报告本次签发或复用的句柄。`mused` 只登记这份列表，业务对象返回的同名 `handle`、`type` 字段不会改变后续路由。源码标记和对象身份分别取证，缺少标记可返回 `unavailable`，原目标失效时不能改查同一行创建的另一实例。见 [ADR 0015](../adr/0015-source-location-evidence.md) 和 [ADR 0017](../adr/0017-session-node-references.md)。

## 运行时与资源释放

**Android 原生。** 开发机用 [Kotlin 编译器和 D8](../../sdk/android/README.md#kotlin-片段编译) 编译片段。编译类路径只有 Android 平台 API 与 Kotlin 标准库，访问业务类型需反射，见 [ADR 0016](../adr/0016-android-eval-platform-classpath.md)。[EvalModule](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/EvalModule.kt) 在可调试进程内为每次执行创建独立的类加载器，父加载器来自应用。API 24–25 通过应用私有缓存加载 DEX，API 26 起支持内存加载。节点在主线程解析，切换到工作线程执行时，界面可能已变化。

**iOS 模拟器原生。** 以下以绑定目标的求值为例。调试器附着后会暂停应用，SDK 此时无法正常响应 RPC。[短调试会话](../../packages/mused/src/eval/ios.ts)将需要 SDK 配合的步骤安排在附着前后。

```mermaid
sequenceDiagram
    participant D as mused
    participant S as 模拟器 SDK
    participant L as lldb-dap
    D->>D: 检查前台，解析 Swift 片段
    D->>S: runtime.resolve
    S-->>D: 复核目标，临时持有实例并返回地址
    D->>D: 暂停本连接心跳
    D->>L: 附着应用，选择主线程或工作线程栈帧
    L->>S: 在目标进程求值并编码结果
    D->>L: readMemory
    L-->>D: 结果缓冲区字节
    D->>L: disconnect，保留目标进程
    D->>D: 恢复心跳
    D->>S: runtime.release
```

[MobileUseEvalBridge](../../sdk/ios/Sources/MobileUseTransport/MobileUseEvalBridge.swift) 在进程内写出结果缓冲区。[DAP 客户端](../../packages/mused/src/eval/lldb-dap.ts) 直接读取字节，避免依赖调试器的文本摘要。异常退出求值流程时仍尝试断开调试器、恢复心跳并释放临时引用。设计依据见 [ADR 0009](../adr/0009-mused-managed-native-debugging.md)。

**Flutter。** 原生插件负责定位引擎和实例，`mused` 通过短连接 Dart VM Service 执行，期间保持 SDK 心跳。外部调试器已提供编译服务时复用该服务，否则由开发机启动匹配版本的编译器。临时引用的消费与释放见 [Dart 执行流程](flutter.md#6-dart-代码执行eval)。

所有后端共享[设备队列](../architecture.md#4-设备锁与命令调度)。Android 支持后台求值，iOS 模拟器在访问原生调试器或 Dart VM Service 前均要求应用位于前台。取消等待后，同步代码仍可能继续执行。请求发出后无法确认结果时，按[执行状态](../commands/eval.md#失败与取消)核实副作用，避免重复执行。

## 实验依据

[Android 编译与加载](../research/android-runtime-probe.md) · [iOS 调试器与对象生命周期](../research/ios-runtime-probe.md) · [Flutter 编译与调试协作](../research/flutter-runtime-probe.md) · [iOS 源码定位](../research/ios-source-location.md)
