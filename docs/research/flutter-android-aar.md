# Flutter Android 双 AAR 与 Kotlin 兼容性实验

2026-12-29，在 `bb110abf`（协议 2）的隔离副本中比较三种接入方式，再单独切换 SDK 构建插件和语言基线。结果支持 [ADR 0027](../adr/0027-flutter-android-aar.md)。实验使用本地 Maven 仓库，沿用工作区版本 0.1.2。公开的同名版本使用协议 1，未包含此次原型。

## 哪些代码需要预编译

使用 [Flutter Demo](../../demos/flutter/)、Flutter 3.47.6、AGP 9.1.0 和 API 24 arm64 模拟器。模板默认 KGP 2.4.0，压力测试按[宿主对照脚本](../../scripts/check-flutter-bridge.sh)显式改成 2.5.0，并在 App 声明 stdlib 2.0.0。此轮 AAR 用 SDK KGP 2.1.20 编译。所有方案都能生成 APK。

| Android Debug 接入方式 | 宿主编译的 MobileUse 源码 | DEX 中的两类调用 | 设备结果 |
|---|---|---|---|
| SDK 与桥接源码，插件单选 2.4.20 | 8,746 行 Kotlin | 0 / 0 | 通过 |
| 仅 SDK 用 AAR，桥接跟随 KGP 2.5.0 | 1,205 行 Kotlin | 5 / 19 | 读树成功，Dart 求值失败 |
| 仅 SDK 用 AAR，桥接恢复 2.4.20 | 1,205 行 Kotlin | 0 / 0 | 通过 |
| SDK 与桥接分别用 AAR | 15 行 Java | 0 / 0 | 通过 |

行数含空行与生成代码。计数只看 MobileUse 代码对 `TailCallAsyncStackTraceEntryKt.wrapContinuation` 和 `SpillingKt.nullOutSpilledVariable` 的调用。与 [ADR 0026](../adr/0026-android-kotlin-toolchain.md#版本与职责) 中整套源码直接用 2.5.0 编译时的 14 / 256 分开统计。

只预编译 SDK 时，`AndroidFlutterEvalService` 等桥接代码仍由宿主编译。执行 `mobileuse eval --runtime flutter '40 + 2'`，得到以下错误。将同一 App 恢复为默认 stdlib 2.5.0 后仍有 5 / 19 处调用，但运行库能提供这两个类，设备用例通过。

```json
{
  "code": "INTERNAL",
  "message": "Failed resolution of: Lkotlin/coroutines/jvm/internal/TailCallAsyncStackTraceEntryKt;",
  "data": { "execution": "not_started" }
}
```

**Java 入口仍可能改变 stdlib。** [Flutter 的 Gradle 插件](https://github.com/flutter/flutter/blob/3.47.6/packages/flutter_tools/gradle/src/main/kotlin/FlutterPluginUtils.kt#L568-L594)在特定配置下自动应用 KGP，AGP 9 也可使用内置 Kotlin。早期原型通过桥接坐标传递 SDK。即使插件 Kotlin 编译任务显示 `NO-SOURCE`，省略显式 stdlib 声明仍使 Debug 的 2.0.0 分别升到 2.5.0 或 2.4.10。恢复[普通依赖声明](https://kotlinlang.org/docs/gradle-configure-project.html#dependency-on-the-standard-library)后保持 2.0.0。最终采用两个直接坐标，保留桥接只依赖 core 的分层。

## 同一份桥接 AAR 跨引擎消费

固定 [Flutter 3.35.0 引擎版本](https://github.com/flutter/flutter/blob/3.35.0/bin/internal/engine.version) `1e9a811bf8e70466596bcf0ea3a8b5adb5f17f7f`，以 `compileOnly` 和 `isTransitive = false` 引入 `io.flutter:flutter_embedding_debug:1.0.0-<engine>`，单测另行引用。Git 插件的 Java 入口持有独立委托，桥接用实际注册的入口实例核对所属引擎。以下各组复用同一份 AAR，设备列只跑 stdlib 2.0.0。

| Flutter | AGP 和 App Kotlin | 接入前后 stdlib | API 24 定向验收 |
|---|---|---|---|
| 3.35.0 | 8.9.1，外置 2.0.0 | 2.0.0 | 路由、混排、双引擎、重建 |
| 3.47.6 | 9.1.0，外置 2.5.0 | 显式 2.0.0、默认 2.5.0 | 同上，另测引用写入、异步恢复和副引擎断连 |
| 3.50.3 | 9.3.1，内置 2.4.10 | 显式 2.0.0、默认 2.4.10 | 路由、混排、双引擎、重建 |

五组接入对照均保持宿主 stdlib、引擎版本和 Release 依赖图。17 项桥接单测、15 项设备用例通过。保留 ServiceLoader 的 `NodeProvider`、`FlutterEvalService` 两项注册。桥接含 43 个 Kotlin 类，AAR 为 97,950 字节。两个直接坐标连同 core、transport、protocol 共 729,220 字节，不含第三方依赖。对照用的 2.4.20 编译器主 JAR 为 58,593,245 字节。实际下载量受缓存影响。

3.47.6 的隔离 Git 工程通过 Debug → Release → Debug。将 MobileUse 的解析来源改为空仓库，Git 仍能拉取，Release 可以构建，Debug 报两个坐标缺失。[Sentry Flutter](https://github.com/getsentry/sentry-dart/blob/main/packages/flutter/android/build.gradle) 和 [FlutterFire](https://github.com/firebase/flutterfire/blob/main/packages/firebase_core/firebase_core/android/build.gradle) 也通过 Gradle 引入原生 SDK。[Sentry 的版本冲突案例](https://github.com/getsentry/sentry-dart/issues/2544)说明还要核对实际解析出的版本。

**耗时只作参考。** 3.47.6 压力组合下，Gradle 离线、依赖已缓存，禁用构建缓存与配置缓存，预热后交替各重建四次。插件模块中位数从 3.15 秒降至 0.62 秒，完整 Debug App 从 9.85 秒降至 8.38 秒。整包两种方案各有两轮更快，不能据此承诺提速。

## SDK 构建插件对照

固定 Gradle 8.14、AGP 8.11.1、JDK 21、JVM 17、compileSdk 35 和 minSdk 24。项目从脚手架 `16853f82` 沿用 Kotlin 2.1.20。[JetBrains 兼容表](https://kotlinlang.org/docs/gradle-configure-project.html)列出的 2.1.20–2.1.21 完整支持上限是 Gradle 8.12.1 和 AGP 8.7.2，2.2.20–2.2.21 则为 8.14 和 8.11.1。选择该系列的[修复版 2.2.21](https://kotlinlang.org/docs/releases.html)。

当前 AGP 携带的 R8 为 8.11.18，介于 [Android 支持表](https://developer.android.com/build/kotlin-support)中 Kotlin 2.2 和 2.3 所列的 8.10.21 与 8.13.19 之间。构建插件兼容范围和字节码工具要求分别检查，不能直接用生产端版本推断所有宿主的 AGP 下限。

- **只换构建插件。** Android、JVM、Compose 三个插件从 2.1.20 同步改到 2.2.21。两组均构建 Android Demo，通过各 92 项模块测试。六个发布模块的 POM 相同，Gradle 依赖声明相同，356 个 Kotlin 类的元数据均为 2.0.0，未引用上述两个协程辅助类。新版会提示旧的 `kotlinOptions.jvmTarget` 已弃用。
- **消费 2.2.21 产物。** 用 [Maven 宿主](../../sdk/android/maven-test/)核对 Java View、Kotlin View 和 Compose。在 KGP 2.0.0、2.0.21、2.1.20、2.2.21 四组中，已有 stdlib 版本均不变，纯 Java 的 Debug 获得 2.0.0。2.0.0 组在 API 24 另验自动握手、读取实际控件和误接入保护。
- **Flutter 复测。** 2.2.21 产出的桥接 AAR 为 98,004 字节。仅复测 3.47.6 的 KGP 2.5.0、stdlib 2.0.0 组合。四张依赖图和 DEX 通过检查，API 24 上 Dart、Kotlin、文件后缀与双引擎消歧用例通过。其余 Flutter 版本、Profile、API 37、完整 CI 和正式发布均未在此轮验证。

## 语言与标准库的独立对照

固定 SDK KGP 2.2.21，将四套配置分别发布到隔离仓库。用[直接引用 SDK 声明的 Kotlin 代码](../../sdk/android/maven-test/kotlin/src/withSdk/kotlin/fixture/Probe.kt)构建 Debug APK。下表合并了 11 组编译对照，未跑设备。

| SDK 语言 / API / stdlib | 宿主 KGP | 结果 |
|---|---|---|
| 2.0 / 2.0 / 2.0.0 | 2.0.0 | 通过 |
| 2.1 / 2.0 / 2.0.0 | 2.0.0、2.0.21 | 通过，stdlib 不变 |
| 2.2 / 2.0 / 2.0.0 | 2.0.0、2.0.21 | stdlib 不变，编译器无法读取 2.2.0 元数据 |
| 2.2 / 2.0 / 2.0.0 | 2.1.0、2.1.20 | 通过，stdlib 不变 |
| 2.2 / 2.2 / 2.2.0 | 2.0.0 | stdlib 升到 2.2.0，编译失败 |
| 2.2 / 2.2 / 2.2.0 | 2.1.0、2.1.20 | 能编译，Debug 的 stdlib 升到 2.2.0 |
| 2.2 / 2.2 / 2.2.0 | 2.2.21 | 通过，stdlib 保持 2.2.21 |

[Kotlin/JVM 库兼容性指南](https://kotlinlang.org/docs/api-guidelines-backward-compatibility.html#choose-compatible-language-and-api-versions)区分消费端的编译器和运行库要求。单独用 Kotlin 2.5.0 编译调用方，搭配 stdlib 2.0.0 或 2.5.0 都能读 2.0 库。反过来，要求 2.5.0 编译器生成语言 2.0 或 API 2.0 的库会失败。

另用相同挂起函数保存 `Continuation`，恢复后返回 42。语言与 API 设为 2.0，运行时只提供 stdlib 2.0.0。2.1.20 和 2.2.21 均正常，2.3.20 和 2.4.20 正常但提示语言 2.0 已弃用，2.5.0 拒绝编译，且对语言 2.2 也已[开始提示弃用](https://kotlinlang.org/docs/compatibility-guide-25.html)。这三版仅做编译器探针。

## 复验方法

1. 用相同提交构建一份本地 Maven 候选。原型给 `stageCentral` 传入上述 `flutterEngineVersion`，将 flutter 加入[发布配置](../../sdk/android/build.gradle.kts)与[清单检查](../../sdk/android/central/bundle.py)，使桥接模块独立编译。以下为 Git 插件原型使用的 Kotlin DSL，目录与变量名可随实现调整。

   ```kotlin
   val mobileUseVersion = file("../../../../VERSION").readText().trim()
   dependencies {
       api("org.jetbrains.kotlin:kotlin-stdlib:2.0.0")
       debugImplementation("io.github.mimichunterz:mobileuse-sdk:$mobileUseVersion")
       debugImplementation("io.github.mimichunterz:mobileuse-flutter:$mobileUseVersion")
   }
   ```

2. 在生成的测试宿主中用 [Gradle 的独占内容过滤](https://docs.gradle.org/current/userguide/filtering_repository_content.html)限定 MobileUse 坐标只来自该候选。沿用[宿主脚本](../../scripts/check-flutter-bridge.sh)分别比较接入前后 Debug / Release 的 compile 和 runtime classpath，核实解析版本与产物摘要。对照组一次只变更一个条件。
3. 对最终 APK 用 `dexdump -d` 按调用方统计指令，将 [TraceReferences 校验](../../scripts/CheckKotlinRuntime.java)的缺失目标范围从 Kotlin 扩展到 Flutter 和 MobileUse。检查引擎、合并 Manifest、两个服务文件以及 [Release 隔离](../../e2e/flutter/release.ts)。用[Git 消费工程](../../e2e/flutter/git-release.ts)切换构建模式，每次重新生成注册文件。
4. 用相同 SHA-256 的 APK 跑 [Eval](../../e2e/flutter/eval.e2e.ts) 和 [catalog](../../e2e/flutter/catalog.e2e.ts) 的 `hybrid`、`dual`、`rebuild` 用例，检查实际返回值、像素与应用回调。原型用临时副本预装待测 APK，避免测试脚本重建源码版。正式入口待 [#133](https://github.com/MimicHunterZ/MobileUse/issues/133) 接入。
