# 0026 Android SDK 与 Kotlin 求值共用兼容基线，独立安装编译器

**Status: accepted**

[ADR 0027](0027-flutter-android-aar.md) 已将 SDK 构建升级到 KGP 2.2.21，并用两个同版 AAR 替代 Flutter Android 源码接入。下文保留最初方案和实验依据。宿主基线、Kotlin 求值、协议与升级规则继续适用。

Android 原生 SDK、Flutter 的 Android 宿主和 Kotlin 片段以 Kotlin 2.0.0 为最低兼容目标。MobileUse 只在显式安装时准备固定版本的求值编译器。已发布的 0.1.2 沿用旧行为。[#133](https://github.com/MimicHunterZ/MobileUse/issues/133) 的实现见[运行时架构](../architecture/runtime.md#运行时与资源释放)。

## 为什么要分开管理

[异步求值](0023-async-eval.md)把每个 Kotlin 片段包装成挂起函数。开发机上的编译器决定生成哪些调用，执行这些调用的标准库来自已安装的 App。两者即使在同一台电脑上构建，也可能来自不同的 Kotlin 安装。

- **编译器生成的依赖。** Kotlin 2.5.0 编译 `42` 也可能引用 `TailCallAsyncStackTraceEntryKt`。[设备 CI](https://github.com/MimicHunterZ/MobileUse/actions/runs/52254555984/job/161593713772) 在宿主中找不到该类。只把编译类路径换成 stdlib 2.1.20 仍能复现。[临时修复](https://github.com/MimicHunterZ/MobileUse/commit/30090687fbb7d8f2d5dda44249dc74b8f46f0f8b) 关闭了该转换，编译器内部参数随版本变化，2.5.0 也已拒绝 `-api-version 2.1`。
- **片段主动调用的新 API。** 即使关闭该转换，使用 2.5.0 自带的标准库编译 `kotlin.uuid.Uuid.generateV7()` 仍能生成调用。放到 stdlib 2.1.20 上执行会抛出 `NoSuchMethodError`。限制片段可见的标准库可以让错误在写入业务数据前暴露。
- **接入 SDK 也会改变依赖。** [0.1.2 的发布元数据](https://repo.maven.apache.org/maven2/io/github/mimichunterz/mobileuse-sdk/0.1.2/mobileuse-sdk-0.1.2.pom) 请求 stdlib 2.1.20。使用 Gradle 8.14、AGP 8.11.1、JDK 21、compileSdk 35、minSdk 24 的最小工程中，Kotlin Gradle Plugin（KGP）1.9.25 单独构建成功，接入后无法读取 SDK 的 2.1.0 元数据。KGP 2.0.0、2.0.21、2.1.20 均能构建 Debug APK，但前两组的 stdlib 都被升到 2.1.20。构建成功与保持依赖版本需要分别验证。

## 版本与职责

| 边界 | 决定 |
|---|---|
| 宿主接入 | 原生与 Flutter Android 的 Kotlin 下限为 2.0.0，保留 Android API 24 和 Flutter 3.35。上游框架更高的要求仍生效。既有 2.0.0 及以上 stdlib 不因接入而升降级。纯 Java 宿主仍可通过 Debug 依赖获得所需运行库 |
| SDK 构建与发布 | 对外以语言和 API 2.0、stdlib 2.0.0 为基线。核对各模块的 Kotlin 元数据、POM、Gradle Module Metadata 和最终消费图。原定的 KGP 2.1.20 和宿主编译 Flutter Android 源码由 [ADR 0027](0027-flutter-android-aar.md) 替代 |
| 求值编译器 | 固定 Kotlin/JVM 2.0.21 及其运行依赖，包括编译器自身的 stdlib 2.0.21。使用 2.0 系列的修复版，避免依赖新编译器模拟旧语言模式 |
| 片段编译与执行 | 语言和 API 2.0，编译类路径只有本机 Android 平台与 stdlib 2.0.0。D8 以同一份标准库作类路径，只发送片段及辅助代码的 DEX。宿主类加载器提供实际运行库 |

最初方案由宿主 KGP 编译 [Flutter 插件](../../sdk/flutter/mobileuse_flutter/android/build.gradle.kts)的 Android 源码。只显式声明普通的 stdlib 2.0.0 依赖可以避免 KGP 自动升版，但实测 Kotlin 2.5.0 配 stdlib 2.0.0 时，依赖图正确的 APK 仍有 14 处 `TailCallAsyncStackTraceEntryKt` 调用和 256 处 `SpillingKt` 调用。只降到语言 2.4 会留下后者，API 24 上连握手消息都无法编码。

第一阶段的源码方案曾将插件的语言和 API 限制为 2.0。Kotlin 2.5 已拒绝 API 2.0，遇到该版本时通过 [Kotlin Build Tools API](https://kotlinlang.org/docs/build-tools-api.html) 仅为插件模块选择 2.4.20 编译器。App 的编译器、语言级别和运行库仍由宿主决定。这个接口需要显式启用实验性 API，KGP 支持的编译器版本有范围限制。更新 KGP 时要重跑[宿主对照](../../scripts/check-flutter-bridge.sh)，同时检查[最终 APK 的 Kotlin 引用](../../scripts/CheckKotlinRuntime.java)和设备握手。

旧版 Flutter 3.35 工程使用 KGP 1.8.10 或 1.9.x 的接入承诺随此次变更结束，需明确迁移提示。[Flutter 3.35 新项目模板](https://github.com/flutter/flutter/blob/3.35.0/packages/flutter_tools/lib/src/android/gradle_utils.dart#L45) 已使用 2.1.0。[AndroidX Core 1.17](https://developer.android.com/jetpack/androidx/releases/core#1.17.0) 要求 KGP 2.0.0，[Sentry Replay](https://github.com/getsentry/sentry-java/blob/8.69.1/sentry-android-replay/build.gradle.kts#L47-L51) 仍显式保留语言与 API 1.9。选择 2.0 依据本项目的消费端验证和维护范围。[ADR 0007](0007-android-coroutines-rpc-lifecycle.md) 的协程生命周期与 Debug 隔离约定保持不变。

## 安装与执行

`mobileuse setup android` 按随版本固定的清单逐个校验 JAR。已有完整安装可直接复用。其余优先从 Gradle、Maven 本地缓存、`KOTLIN_HOME` 和 Android Studio 复制内容一致的文件，只从 Maven Central 补齐缺件。并发、下载中断或校验失败都不得暴露半套工具链。完整校验后原子发布到 MobileUse 自有的版本目录。不同版本并存，升级不清除旧版。

一次实验中编译器与运行依赖共 8 个 JAR，加上片段标准库约 64 MiB。独立安装让其他命令免于承担这部分下载，也让首次求值的时限只覆盖求值流程。守护进程离线读取指定版本，缺件或损坏时返回 `COMPILE_ERROR` 和 `not_started`，提示重新安装。执行时不再搜索系统 Kotlin，也不回退到其他版本。

JDK、Android SDK 与 D8 由开发机提供。沿用[平台类路径与反射](0016-android-eval-platform-classpath.md)，无需读取宿主工程。继续选择本机已安装的最高可用数字版本平台和 Build Tools，JVM 目标为 17，D8 使用 `--min-api 24`。脱糖不补齐任意 Framework API。片段在 API 24 调用 API 26 才有的 `NotificationChannel` 时，保留实际异常和执行状态，由 Agent 核对副作用后选择替代办法。失败不回滚，执行结果未知时不得自动重放。

## 升级边界

已发布的 0.1.2 使用协议 1。异步求值和本次 Kotlin 工具链变更随协议 2 一起交付。CLI、守护进程和 SDK 沿用[统一协议握手](../architecture.md#协议与扩展边界)，只接受相同的协议号。

不同提交的开发构建可能共用协议 2。早期开发版守护进程会继续使用系统 Kotlin，安装文件不会改变运行中的进程。切换源码构建时按[升级步骤](../../.agents/skills/mobileuse/references/daemon-stop.md)重启守护进程，同版补装文件只需重跑安装命令。

## 验证边界

用真实片段模板、JDK 17、Android 37.1 平台和 D8 36.0.0 验证过所选组合。无需内部开关，`42`、`suspendCoroutine`、`callSuspend` 均生成面向 API 24 的 DEX。在 JVM 上用替身 Application、真实 Continuation 和 stdlib 2.0.0 验证了返回值与挂起恢复，`Uuid.generateV7()` 在编译期被拒绝。集成验收见[发布消费测试](../../sdk/android/check-maven.py)、[安装包测试](../../scripts/npm-android.ts)和[设备求值套件](../../e2e/README.md#应用内求值)。
