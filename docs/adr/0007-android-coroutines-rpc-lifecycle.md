# Android SDK 使用 Kotlin 协程管理 RPC 与快照采集生命周期

**Status: accepted**

Android SDK 在采集 UI 快照时需要并发请求多个 Flutter 引擎、按稳定顺序回填子树，并在请求超时、调用方取消或会话断连时停止相关工作。此前实现由 `LocalSocketTransport` 的无界缓存线程池、`RequestCancellation`、`MainThread` 的 25 ms `CountDownLatch` 轮询以及三层 `CompletableFuture` 链拼装而成，存在两类结构性问题：

- `UiModule` 取消最后一层 `CompletableFuture` 时，取消不会沿 `thenApply` / `thenApplyAsync` 链向上游传播，迟到的通道回包仍会在 `ForkJoinPool.commonPool()` 上触发 JSON 解码。
- 按登记顺序阻塞 `future.get()` 会延迟感知失败；同时 `future.get()` 将子任务抛出的 `MobileUseException` 包装为 `ExecutionException`，在路由层易被归类为 `INTERNAL`。

讨论记录见 [Issue #31](https://github.com/MimicHunterZ/MobileUse/issues/31)。

## 决策

在 Android SDK 中用 `kotlinx-coroutines-android` 覆盖完整 RPC 生命周期。按会话隔离请求，单次失败只影响对应请求，断连取消整个会话。这样新旧会话即使复用同一 `requestId`，也不会相互取消。同步遍历和流式编码仍须协作检查取消。

[异步子树](../architecture/ui-snapshot.md#异步子树与失败处理)同批并发等待，失败时立即取消同批剩余工作，全部成功后才按登记顺序合并。公开 SPI 使用 Kotlin 语言级 `suspend` 函数类型，避免把宿主扩展绑定到 `kotlinx.coroutines` 类型。[ADR 0020](0020-protocol-module-boundaries.md) 拆分服务与传输后保留这一生命周期。

## 依赖与兼容策略

后续 [ADR 0026](0026-android-kotlin-toolchain.md) 将宿主 Kotlin 下限调整为 2.0.0。以下保留当时选用协程版本的依据。

当时将[协程依赖](../../sdk/android/mobileuse-core/build.gradle.kts)留在实现层，选用 Kotlin 1.8 编译的 1.7.3，避免让 Kotlin 1.8 / 1.9 宿主被迫消费需要 Kotlin 2.0+ 元数据的版本。高版本宿主可选用自身更高版本的协程运行时。Debug 隔离见 [ADR 0004](0004-build-only-integration.md)。

## 取舍与验证

- **放弃的替代方案**：
  - 保留 `CompletableFuture` 并手写取消回调与 fail-fast 批等待：虽可维持零运行时依赖，但后续 M1.5/M2 的触摸观察超时、多引擎交互与异步脚本仍需继续扩展自研并发原语，且与 iOS 端模型割裂。
  - 仅在 `UiModule` 内部引入协程：外层仍需保留 `RequestCancellation`、`MainThread` 与线程池并在入口 `runBlocking` 桥接，同时承担依赖成本与双套并发复杂度。
- **代价**：异步 `NodeProvider` 面向 Kotlin 实现，不再支持纯 Java 直接实现 `suspend` 回调；宿主扩展点统一收口为 `NodeProvider` 与 `NodeAdapter`。
- **验证**见 [RPC 会话](../../sdk/android/mobileuse-transport/src/test/kotlin/io/github/mimichunterz/mobileuse/transport/RpcRouterTest.kt)和[异步回填](../../sdk/android/mobileuse-core/src/test/kotlin/io/github/mimichunterz/mobileuse/core/SnapshotContextTest.kt)用例。当时也在 Android 与 Flutter 上验证了取消和失败传播。
