# 0027 Flutter Android 使用两个同版 AAR，SDK 统一用 KGP 2.2.21 构建

**Status: accepted**

[#133](https://github.com/MimicHunterZ/MobileUse/issues/133) 第二阶段已在[构建与注册](../architecture/flutter.md#1-构建与注册)中实现。本文替代 [ADR 0026](0026-android-kotlin-toolchain.md#版本与职责) 中的 SDK 构建版本与 Flutter Android 源码接入方式。宿主下限、求值工具链、协议 2 和 iOS 接入保持不变。

## 为什么连桥接也要预编译

同一份 Kotlin 源码交给不同宿主编译，可能生成不同的标准库调用。把原生 SDK 换成 AAR 后，`AndroidFlutterEvalService` 和 `FlutterEvalClient` 仍有挂起函数。用 KGP 2.5.0、stdlib 2.0.0 实测，APK 能构建、启动和读树，但执行 Dart `40 + 2` 时 Android 桥接缺少 `TailCallAsyncStackTraceEntryKt`，用户代码尚未执行。

只为插件选择 2.4.20 编译器能解决这组冲突，但需要额外解析编译器，依赖 [Kotlin Build Tools API](https://kotlinlang.org/docs/build-tools-api.html) 的实验性接口与版本窗口，还要在插件中同步维护 Android 模块依赖。我们决定由 MobileUse 编译所有 Android Kotlin 实现，宿主只编译用于注册的 Java 入口。依据见[方案对照与设备实验](../research/flutter-android-aar.md)。

## 依赖与职责

Flutter App 只声明 `mobileuse_flutter` 这一个 Git 开发依赖。[Flutter 工具](https://github.com/flutter/flutter/blob/3.35.0/packages/flutter_tools/lib/src/platform_plugins.dart#L170-L250)需要在 `src/main` 找到与 [pubspec.yaml](../../sdk/flutter/mobileuse_flutter/pubspec.yaml) 一致的 Java 入口。Debug 变体并列引入原生 SDK 和桥接 AAR。这样纯原生宿主不必依赖 Flutter，Release 和 Profile 也无需调试产物。依赖图与服务清单见[发布产物校验](../../sdk/android/central/bundle.py)。

桥接以 [Flutter 3.35.0 的 embedding](https://github.com/flutter/flutter/blob/3.35.0/bin/internal/engine.version) 为编译基线，宿主提供实际引擎。升级时用同一份最低版本编出的 AAR 检查各宿主的二进制引用和设备行为。多引擎归属与解绑见[引擎生命周期](../architecture/flutter.md#2-引擎生命周期与通道)。

## Kotlin 版本由谁决定

[SDK 构建](../../sdk/android/build.gradle.kts)采用 KGP 2.2.21，语言、API 和元数据保留 2.0 基线。宿主和[求值编译器](0026-android-kotlin-toolchain.md#版本与职责)各自选用兼容的工具链。

2.1.20 能完成构建，但 Gradle 和 AGP 都超出其[完整支持范围](https://kotlinlang.org/docs/gradle-configure-project.html)。2.2.21 覆盖现有组合且支持语言 2.0。2.3、2.4 会提示语言 2.0 已弃用。2.5 移除了这一编译模式，仍能消费 2.0 库。SDK 目前无需 2.1 的语法，提升到 2.2 又会使 Kotlin 2.0 宿主无法读取元数据。以后在构建工具升级或确需新特性时，分别复核[编译器、元数据和标准库](../research/flutter-android-aar.md#语言与标准库的独立对照)。

即使入口全用 Java，Flutter 或 AGP 仍可能为插件启用 Kotlin。[插件](../../sdk/flutter/mobileuse_flutter/android/build.gradle.kts)显式声明 stdlib 下限，防止隐式请求更高版本，同时允许宿主自行升级。

## 版本来源与失败边界

外部项目只支持已发布的 Git 标签。两个坐标读取同一份 [VERSION](../../VERSION)，经 Maven Central 解析。App 直接声明的严格版本或强制选择可能覆盖传递约束，因此在包含插件的 App 运行时依赖图上核对最终选中的 MobileUse 版本。普通用户无需再添加原生依赖、导入 Dart 包或修改应用入口。对 `main` 和任意未发布提交不承诺直接可用。

仓库开发、Demo 和 CI 自动从当前源码生成隔离的本地 Maven 仓库，并限定 MobileUse 的解析来源，避免命中公开同版本的旧文件。缺包或版本不一致时明确报告失败，不回退到源码、其他仓库或旧版本。Release 和 Profile 应能在缺少这两个 AAR 时构建。

代价是 Git 标签与 Maven 产物必须配套。推送标签会先触发[发布流程](../release.md#跟踪和验证)，此时 Git 可能已可拉取。待 Central 同版产物可下载、与发布清单核对一致且发布流程完成后，再宣布 Flutter Android 版本可用。
