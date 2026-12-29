# 0027 Flutter Android 使用两个同版 AAR，SDK 统一用 KGP 2.2.21 构建

**Status: accepted**

[#133](https://github.com/MimicHunterZ/MobileUse/issues/133) 第二阶段已在[构建与注册](../architecture/flutter.md#1-构建与注册)中实现。本文替代 [ADR 0026](0026-android-kotlin-toolchain.md#版本与职责) 中的 SDK 构建版本与 Flutter Android 源码接入方式。宿主下限、求值工具链、协议 2 和 iOS 接入保持不变。

## 为什么连桥接也要预编译

同一份 Kotlin 源码交给不同宿主编译，可能生成不同的标准库调用。把原生 SDK 换成 AAR 后，`AndroidFlutterEvalService` 和 `FlutterEvalClient` 仍有挂起函数。用 KGP 2.5.0、stdlib 2.0.0 实测，APK 能构建、启动和读树，但执行 Dart `40 + 2` 时 Android 桥接缺少 `TailCallAsyncStackTraceEntryKt`，用户代码尚未执行。

只为插件选择 2.4.20 编译器能解决这组冲突，但需要额外解析编译器，依赖 [Kotlin Build Tools API](https://kotlinlang.org/docs/build-tools-api.html) 的实验性接口与版本窗口，还要在插件中同步维护 Android 模块依赖。我们决定由 MobileUse 编译所有 Android Kotlin 实现，宿主只编译用于注册的 Java 入口。依据见[方案对照与设备实验](../research/flutter-android-aar.md)。

## 依赖与职责

Flutter App 继续通过一个 Git 开发依赖 `mobileuse_flutter` 自动注册 Dart 和原生插件。下面是 Android Debug 的直接依赖，省略第三方库。两个 AAR 是并列的 Maven 坐标，传递依赖由 Gradle 解析。

```text
mobileuse_flutter（Git 插件，MobileUsePlugin.java）
├── mobileuse-sdk.aar
│   ├── mobileuse-core.aar → mobileuse-protocol.jar
│   └── mobileuse-transport.aar → mobileuse-core、mobileuse-protocol
└── mobileuse-flutter.aar → mobileuse-core
```

- **Git 插件**在 `android/src/main/java` 保留与 [pubspec.yaml](../../sdk/flutter/mobileuse_flutter/pubspec.yaml) 一致的 `MobileUsePlugin`，供 [Flutter 工具发现](https://github.com/flutter/flutter/blob/3.35.0/packages/flutter_tools/lib/src/platform_plugins.dart#L170-L250)。每个入口实例只转发所属引擎的 attach 和 detach。两个坐标只用 `debugImplementation` 引入。Release 和 Profile 的入口若参与编译，使用空实现，均不引入调试 AAR。
- **原生 SDK**通过 AndroidX Startup 完成初始化和服务装配，继续负责原生采集、会话及 Kotlin 求值。纯原生宿主不引入桥接或 Flutter 引擎。
- **桥接 AAR**复用 [mobileuse-flutter](../../sdk/android/mobileuse-flutter/)，收纳 `MobileUseBridge`、`FlutterProvider`、通道、生成的编解码器和 `AndroidFlutterEvalService`。保留 `NodeProvider`、`FlutterEvalService` 两份 ServiceLoader 声明。按 [ADR 0020](0020-protocol-module-boundaries.md)，在 MobileUse 模块中只直接依赖 core。通过引擎注册的实际入口实例核对归属，解绑时移除处理器、清空就绪状态与活跃记录，保持[多引擎和会话语义](../architecture/flutter.md#2-引擎生命周期与通道)。
- **引擎**以 [Flutter 3.35.0 的 embedding](https://github.com/flutter/flutter/blob/3.35.0/bin/internal/engine.version) 为编译基线，使用非传递的 `compileOnly`。宿主提供实际引擎。AAR 不打包引擎类，POM 和 Gradle Module Metadata 不发布引擎依赖。升级 Flutter 时用同一份最低版本编出的 AAR 检查各宿主的二进制引用和设备行为。

## Kotlin 版本由谁决定

| 范围 | 决定 |
|---|---|
| MobileUse 构建 | Kotlin Android、JVM 和 Compose 编译器插件同步升至 2.2.21。保留 Gradle 8.14、AGP 8.11.1、JDK 21、compileSdk 35 和 JVM 17 字节码目标。六个发布模块统一使用语言与 API 2.0、元数据 2.0.0、普通 stdlib 2.0.0 依赖 |
| 宿主 | Android API 24+、Flutter 3.35+、Kotlin 和 stdlib 2.0.0+。宿主保留原有外置 KGP 或 AGP 内置 Kotlin，以及上游更高的要求。纯 Java 宿主无需应用 KGP |
| Kotlin Eval | 仍按 [ADR 0026](0026-android-kotlin-toolchain.md#安装与执行) 单独安装 2.0.21 编译器及自身运行依赖。片段用语言与 API 2.0、stdlib 2.0.0 编译，运行时只使用 App 的标准库 |

2.1.20 能完成构建，但 Gradle 和 AGP 都超出其[完整支持范围](https://kotlinlang.org/docs/gradle-configure-project.html)。2.2.21 覆盖现有组合且支持语言 2.0。2.3、2.4 会提示语言 2.0 已弃用。2.5 移除了这一编译模式，仍能消费 2.0 库。SDK 目前无需 2.1 的语法，提升到 2.2 又会使 Kotlin 2.0 宿主无法读取元数据。以后在构建工具升级或确需新特性时，分别复核[编译器、元数据和标准库](../research/flutter-android-aar.md#语言与标准库的独立对照)。

即使入口全用 Java，Flutter 或 AGP 仍可能为插件启用 Kotlin。插件保留显式的 `api("org.jetbrains.kotlin:kotlin-stdlib:2.0.0")`，避免隐式请求更高版本。它声明最低依赖，允许宿主解析到更高版本。移除插件对 KGP 的主动应用和版本判断、编译器选择、Kotlin 任务配置、跨目录源码与资源拼装，以及重复声明的 Startup、协程和 HiddenApiBypass 依赖。

## 版本来源与失败边界

外部项目只支持已发布的 Git 标签。两个坐标读取同一份 [VERSION](../../VERSION)，经 Maven Central 解析。App 直接声明的严格版本或强制选择可能覆盖传递约束，因此在包含插件的 App 运行时依赖图上核对最终选中的 MobileUse 版本。普通用户无需再添加原生依赖、导入 Dart 包或修改应用入口。对 `main` 和任意未发布提交不承诺直接可用。

仓库开发、Demo 和 CI 自动从当前源码生成隔离的本地 Maven 仓库。分发验收直接使用同一候选清单中的 Maven 文件。两者都限定 MobileUse 的解析来源，避免命中公开同版本的旧文件。缺包或版本不一致时明确报告失败，不回退到源码、其他仓库或旧版本。Release 和 Profile 应能在缺少这两个 AAR 时构建。

代价是 Git 标签与 Maven 产物必须配套。推送标签会先触发[发布流程](../release.md#跟踪和验证)，此时 Git 可能已可拉取。只有 Central 同版产物可下载、核对一致且消费验证通过后，才宣布 Flutter Android 版本可用。
