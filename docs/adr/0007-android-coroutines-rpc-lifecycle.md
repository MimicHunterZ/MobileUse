# Android SDK 使用 Kotlin 协程管理 RPC 与快照采集生命周期

**Status: accepted**

Android SDK 在采集 UI 快照时需要并发请求多个 Flutter 引擎、按稳定顺序回填子树，并在请求超时、调用方取消或会话断连时停止相关工作。此前实现由 `LocalSocketTransport` 的无界缓存线程池、`RequestCancellation`、`MainThread` 的 25 ms `CountDownLatch` 轮询以及三层 `CompletableFuture` 链拼装而成，存在两类结构性问题：

- `UiModule` 取消最后一层 `CompletableFuture` 时，取消不会沿 `thenApply` / `thenApplyAsync` 链向上游传播，迟到的通道回包仍会在 `ForkJoinPool.commonPool()` 上触发 JSON 解码。
- 按登记顺序阻塞 `future.get()` 会延迟感知失败；同时 `future.get()` 将子任务抛出的 `MobileUseException` 包装为 `ExecutionException`，在路由层易被归类为 `INTERNAL`。

讨论记录见 [Issue #31](https://github.com/MimicHunterZ/MobileUse/issues/31)。

## 决策

在 Android SDK 中引入 `kotlinx-coroutines-android`，覆盖**完整 RPC 请求生命周期**（而非仅局限于 `UiModule`）：

1. **会话与请求作用域**：`LocalSocketTransport` 的 `acceptLoop` 与 `ActiveSession.runLoop` 继续使用专用阻塞 I/O daemon 线程；每个 `ActiveSession` 持有独立的 `RpcSession`（内含 `CoroutineScope(SupervisorJob() + Dispatchers.Default)` 与会话专属的 `requestId -> Job` 映射）。单个 `RpcRequest` 启动为该作用域下的子 `Job`，会话关闭时取消整个作用域，单个 RPC 失败不影响同会话其他 RPC，跨会话抢占时同名 `requestId` 互不干扰。
2. **超时与取消**：`RpcRouter` 以 `withTimeout(timeoutMs)` 包裹模块执行并统一映射超时与错误码；收到 `RpcCancel` 时由当前 `RpcSession` 取消对应 `Job`。移除 `RequestCancellation` 与 `MainThread` 的 25 ms 轮询。同步遍历与流式编码通过 `currentCoroutineContext().ensureActive()`（或活跃判定闭包）协作检查取消。
3. **SPI 形态**：
   - 原内置 `MobileUseModule`（`sealed class`）的 `internal` 分发方法 `handle` 与 `handleStream` 改为 `suspend fun`，移除 `RequestCancellation` 参数（后续按 [ADR 0020](0020-protocol-module-boundaries.md) 拆层为 `mobileuse-core` 的强类型 `suspend` 服务接口 `UiService` / `EvalService` 与 `mobileuse-transport` 内部生成的 `GeneratedDispatcher`，协程会话、取消与超时生命周期保持不变）。
   - `NodeProvider.snapshot` 保持主线程同步调用；`SnapshotContext` 提供 `defer` 与 `deferReply` 异步回填接口，与 iOS 端 [NodeSpi.swift](../../sdk/ios/Sources/MobileUseCore/NodeSpi.swift) 保持对称。
   - 公开 SPI 签名仅使用 Kotlin 语言级 `suspend` 函数类型，不暴露 `kotlinx.coroutines.*` 类型（如 `Deferred`、`CoroutineScope`）。
4. **分批回填与失败传播**：`UiModule` 保留现有分批回填模型。每批在 `coroutineScope` 内以 `async` 启动任务并通过 `awaitAll()` 等待，任一子任务失败立即取消同批其他任务；全部成功后在 `Dispatchers.Main.immediate` 按登记顺序合并。迟到的 `MethodChannel` 回包在进入 `Dispatchers.Default` 解码前检查取消并丢弃。

## 依赖与兼容策略

后续 [ADR 0026](0026-android-kotlin-toolchain.md) 将宿主 Kotlin 下限调整为 2.0.0。以下保留当时选用协程版本的依据。

- `mobileuse-core` 以 `implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.7.3")` 声明协程依赖，不作为 `api` 传递到宿主编译期 classpath。
- 声明 `1.7.3`（由 Kotlin 1.8 编译）避免 Gradle 版本解析将 Kotlin 1.8 / 1.9 宿主的协程强行拉升到需要 Kotlin 2.0+ metadata 的高版本；高版本宿主可自然选用自身更高版本的协程运行时。
- Android SDK 仅接入 Debug 变体（见 [ADR 0004](0004-build-only-integration.md)），不增加 Release 产物依赖。

## 取舍与验证

- **放弃的替代方案**：
  - 保留 `CompletableFuture` 并手写取消回调与 fail-fast 批等待：虽可维持零运行时依赖，但后续 M1.5/M2 的触摸观察超时、多引擎交互与异步脚本仍需继续扩展自研并发原语，且与 iOS 端模型割裂。
  - 仅在 `UiModule` 内部引入协程：外层仍需保留 `RequestCancellation`、`MainThread` 与线程池并在入口 `runBlocking` 桥接，同时承担依赖成本与双套并发复杂度。
- **代价**：异步 `NodeProvider` 面向 Kotlin 实现，不再支持纯 Java 直接实现 `suspend` 回调；宿主扩展点统一收口为 `NodeProvider` 与 `NodeAdapter`。
- **验证**：单元测试覆盖单请求取消、超时、会话断连取消、`MobileUseException` 错误码透传、批内快失败立即取消慢任务，以及取消后迟到回包不触发解码；当时也在 Android 与 Flutter 上验证了这些行为。
