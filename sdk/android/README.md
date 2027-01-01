# Android SDK 接入

通过 Maven Central 将 MobileUse 接入原生 Android 应用。支持 View、Jetpack Compose 及两者混排，Android 7.0（API 24）及以上的真机和模拟器。SDK 通过 AndroidX Startup 在 Debug 应用的主进程自动初始化，不需要修改业务入口。Flutter 宿主请使用 [Flutter 插件](../flutter/README.md)，不要重复添加原生 SDK。

## 接入 Debug 构建

### 环境与版本

本页的 Kotlin 基线和 `setup android` 从协议 2 起生效。用 `mobileuse --version` 核对协议。使用开发构建时，请从同一提交构建 CLI 和 SDK。

- Kotlin 宿主要求 Kotlin 2.0.0+。使用独立 Kotlin Gradle Plugin（KGP）的 1.x 工程需先升级到 2.0.0 或宿主依赖要求的更高版本。AGP 内置 Kotlin 的工程沿用内置方式。纯 Java 工程无需应用 Kotlin 插件，Debug 依赖会提供标准库。
- Kotlin 下限与设备系统版本相互独立。保留原有 `minSdk`（最低 24）、版本目录和构建变体。MobileUse 不改写宿主工程。
- 准备可通过 ADB 连接的 Android 设备或模拟器。SDK、Compose 扩展和 XML 插件使用同一发布版本。

### View

确保工程实际生效的依赖仓库包含 `mavenCentral()`。在目标 App 模块添加 Debug 依赖，沿用工程的 Gradle DSL 或版本目录。以下示例使用 Kotlin DSL。

```kotlin
dependencies {
    debugImplementation("io.github.mimichunterz:mobileuse-sdk:0.2.0")
}
```

### Compose

在上述依赖基础上加入 Compose 扩展。保留现有 Compose UI 依赖；把示例中的 `ui-tooling-data` 版本替换为宿主 Compose UI 的实际版本。它用于提供 Compose 检查和源码定位信息。

```kotlin
dependencies {
    debugImplementation("io.github.mimichunterz:mobileuse-compose:0.2.0")
    debugImplementation("androidx.compose.ui:ui-tooling-data:1.7.8")
}

android {
    packaging.resources.merges += "META-INF/services/io.github.mimichunterz.mobileuse.core.NodeProvider"
}
```

存在多个 NodeProvider 时需要合并服务注册文件，避免打包时丢失采集器。

## 验证接入

构建并运行 Debug 变体，确认前台应用可被发现，能够读取真实业务控件；启用源码定位时，核对返回位置与实际源文件。

### 核对 Kotlin 依赖

接入前后在同一变体分别检查编译和运行依赖。将 `:app` 和变体名替换为实际值。

```sh
./gradlew :app:dependencyInsight --configuration debugCompileClasspath --dependency org.jetbrains.kotlin:kotlin-stdlib
./gradlew :app:dependencyInsight --configuration debugRuntimeClasspath --dependency org.jetbrains.kotlin:kotlin-stdlib
```

以最终解析出的版本为准。协议 2 的 SDK 对外使用 Kotlin 语言和 API 2.0，声明 stdlib 2.0.0。已有 2.0.0 及以上标准库的宿主应保持原版本。旧发布物的依赖差异见 [ADR 0026](../../docs/adr/0026-android-kotlin-toolchain.md)。

[SDK 构建脚本](build.gradle.kts)使用 KGP 2.2.21 构建发布物。宿主无需对齐该版本，原生应用也无需引入 Flutter 桥接。版本选择见 [ADR 0027](../../docs/adr/0027-flutter-android-aar.md)。

### Release 隔离

构建宿主 Release 变体，核对实际 Release runtime classpath、合并 Manifest 和 APK。Release 中不应包含 MobileUse 调试 SDK、初始化器、Provider 服务声明或调试实现。如果启用了 XML 定位插件，还须确认 APK 内没有 `MOBILEUSE_XML_2|` 源码标记（包括 UTF-16LE 编码）。允许其他业务依赖使用 AndroidX Startup；不应删除宿主原本需要的初始化器。

可用 Gradle 的依赖报告和 APK Analyzer 查看 DEX、Manifest 及资源，在可用测试设备上按 Debug → Release → Debug 验证：Debug 能被发现，Release 不提供调试服务。

## Debug XML 源码位置

XML 精确行号为选配功能，不影响基础采集。需要原始文件和行号时，保留 Debug SDK 依赖，在 `settings.gradle.kts` 的 `pluginManagement.repositories` 中加入 `mavenCentral()`。在应用模块已有的 `plugins` 块中添加以下声明。

```kotlin
id("io.github.mimichunterz.mobileuse.xml-locate") version "0.2.0"
```

重新构建并安装 Debug 变体，验证 XML 源码位置。

构建插件只负责产生 XML 来源证据，SDK 不运行任何构建代码。仅支持已验的 AGP 8.11.1、9.4.0 及 SDK Build Tools 35.0.0 或 36.0.0。宿主只使用 SDK、没有接插件也能使用系统路径。无需改独立资源生成器；Release 不接入。

这个入口只标记已知优先级唯一的应用 XML 或能确定归属的仓库 AAR。普通 default / land / port 布局参与；其他限定符不标记。布局别名、同名库布局、无法确认 AAR 集合的本地项目混合依赖、Data Binding、动态功能模块、命名空间资源、ANDROID_AAPT_IGNORE 与其他 AAPT 链接参数不做未经验证的覆盖。如果宿主用 project() 直接引用本地 Gradle 模块、公开产物不能完整覆盖它的资源，整个 Debug 变体不打标。这也包括仓库 Demo 的默认 project() SDK 接入。使用仓库发布的 SDK AAR 或明确的本地 AAR 文件可走已验路径。保留的资源 ID 为 mobileuse_locate_xml_source；检测到冲突则整个变体不打标。

构建插件与 SDK 需同步更新。标记缺失、校验失败或与资源配置不符时，API 29+ 可回查系统布局资源，API 24–28 返回不可用；系统编译行号仅作候选，不等同于源码的精确行。

## Kotlin 片段编译

升级时请先用原 CLI [停止旧守护进程](../../.agents/skills/mobileuse/references/daemon-stop.md)，同步更新 CLI 和 SDK 并重新构建 Debug 应用。首次使用 Kotlin 求值或升级 CLI 后，在申请设备锁前执行 [setup android](../../.agents/skills/mobileuse/references/setup-android.md)。无需连接设备。准备好 `PATH` 中的 JDK（建议 17+，含 `java`、`jar`）、Android SDK Platform 和 Build Tools。非标准 SDK 目录请先设置 `ANDROID_HOME`。

```sh
mobileuse setup android
# 连接 Debug 应用、选定目标并取得设备锁后
mobileuse eval --runtime native '42'
```

工具链安装在 `$MOBILEUSE_HOME/toolchains/kotlin/2.0.21`，主目录默认是 `~/.mobileuse`。安装优先复制本机内容匹配的 JAR，全部缺失时需下载约 64 MiB。受限网络下，请允许开发机通过 HTTPS 访问 `repo1.maven.org`。若 Maven Central 将编译器下载请求重定向到 GitHub，还需放行 `github.com` 和 `release-assets.githubusercontent.com`。

求值本身离线运行，不读取宿主工程，也无需在 App 中添加第二份标准库。缺件或校验失败时返回 `COMPILE_ERROR`、`not_started`，在同一主目录重新安装即可。

片段只可见 Kotlin 2.0 API、stdlib 2.0.0 和开发机选定的 Android 平台。访问业务类需反射。实际执行使用设备上的 Android API 和 App 的标准库。D8 的 `--min-api 24` 不会补齐高版本 Framework 类，调用前可先读 `android.os.Build.VERSION.SDK_INT`。失败后按 [eval 回执](../../.agents/skills/mobileuse/references/eval.md#失败与取消)核对副作用，再决定是否换用其他方法。
