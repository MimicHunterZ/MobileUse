# Android SDK 接入

## 复制给 Coding Agent

```text
请为当前 Android 工程接入 MobileUse，实际构建并验证。先读工程指引和 Git 状态，识别 App 模块、构建变体、版本目录和 Gradle DSL，保留用户改动。仅支持 API 24+，不要自行提高 minSdk 或下载模拟器。Flutter 宿主改用 https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/flutter/README.md 的开发依赖，不要重复添加原生 SDK。

检查 muse --version，用 data.cli 对应的已发布版本 V。缺 CLI 时在开发机用 Node.js 24+ 安装 @mimichunterz/mobileuse 和执行 muse skill install，不把 Node.js 加入宿主构建。检查仓库中有 mavenCentral()，在 App 中用 debugImplementation 引用 io.github.mimichunterz:mobileuse-sdk:V。Compose 另加同版 mobileuse-compose、与宿主 Compose UI 对齐的 androidx.compose.ui:ui-tooling-data，合并 META-INF/services/io.github.mimichunterz.mobileuse.core.NodeProvider。需要 XML 精确行号时在 pluginManagement.repositories 启用 mavenCentral()，在应用模块应用 io.github.mimichunterz.mobileuse.xml-locate 版本 V，仅对支持的布局验证。

运行 Debug 到空闲测试设备。用 muse devices、muse apps -d "$SERIAL" 确认前台应用。用 muse lock -d "$SERIAL" 取得 data.lockId，执行 muse tree --lock "$LOCK" -a "$APP_ID" 核对真实控件。需要定位时用本次树的引用执行 muse locate @编号 --lock "$LOCK" -a "$APP_ID"，对照源文件与行号。最后用 muse unlock --lock "$LOCK" 释放自己的锁。检查 Release 依赖图和 APK 无 SDK、初始化器和 XML 标记，报告变更、验证证据和未验证项。
```

## 接入 Debug 构建

Android 设备和模拟器最低支持 API 24。AndroidX Startup 在应用主进程自动初始化。[Flutter 宿主](../flutter/README.md)使用开发依赖即可。

确保依赖仓库包含 `mavenCentral()`。以下以 `0.1.1` 为例，升级时将 SDK、Compose 扩展和插件一并换成目标版本。

在应用模块的 `build.gradle.kts` 中添加 Debug 依赖。以下示例使用 Compose。仅使用 View 时保留 `mobileuse-sdk` 即可。

```kotlin
android {
    packaging.resources.merges += "META-INF/services/io.github.mimichunterz.mobileuse.core.NodeProvider"
}

dependencies {
    debugImplementation("io.github.mimichunterz:mobileuse-sdk:0.1.1")
    debugImplementation("io.github.mimichunterz:mobileuse-compose:0.1.1")
    debugImplementation("androidx.compose.ui:ui-tooling-data:1.7.8")
}
```

本地开发 SDK 时才在宿主 `settings.gradle.kts` 顶层添加 `includeBuild("/path/to/MobileUse/sdk/android")`，替换 Maven 坐标。Compose 宿主沿用自己的 UI 依赖，`ui-tooling-data` 用于源码定位，版本与宿主 Compose UI 对齐。存在多个 Provider 时合并服务注册文件，避免丢失采集器。仓库内的 [Android Demo](../../demos/android/build.gradle.kts) 与 SDK 同属一个构建，直接使用 `project(...)`。

构建并启动 Debug 应用，在前台执行 [首次查询](../../docs/development.md#读取界面并点击一次)。`muse apps` 应列出该应用的 `ui` 模块，`muse tree` 可读取 View 和 Compose 节点。需要 XML 行号或 Kotlin 求值时，再按下面的说明准备环境。

## Debug XML 源码位置

需要 XML 精确行号时，保留 Debug SDK 依赖，在 `settings.gradle.kts` 的 `pluginManagement.repositories` 中加入 `mavenCentral()`。在应用模块已有的 `plugins` 块中添加以下声明。

```kotlin
id("io.github.mimichunterz.mobileuse.xml-locate") version "0.1.1"
```

本地调试插件时可在 `pluginManagement` 中使用 `includeBuild("/path/to/MobileUse/sdk/android/xml-locate-plugin")`，此时省略插件版本。重新构建并安装 Debug 变体，通过 `muse tree` 获取引用，再执行 `muse locate`。

构建插件只负责产生 XML 来源证据，SDK 不运行任何构建代码。仅支持已验的 AGP 8.11.1、9.4.0 及 SDK Build Tools 35.0.0 或 36.0.0。宿主只使用 SDK、没有接插件也能使用系统路径。无需改独立资源生成器；Release 不接入。

这个入口只标记已知优先级唯一的应用 XML 或能确定归属的仓库 AAR。普通 default / land / port 布局参与；其他限定符不标记。布局别名、同名库布局、无法确认 AAR 集合的本地项目混合依赖、Data Binding、动态功能模块、命名空间资源、ANDROID_AAPT_IGNORE 与其他 AAPT 链接参数不做未经验证的覆盖。如果宿主用 project() 直接引用本地 Gradle 模块、公开产物不能完整覆盖它的资源，整个 Debug 变体不打标。这也包括仓库 Demo 的默认 project() SDK 接入。使用仓库发布的 SDK AAR 或明确的本地 AAR 文件可走已验路径。保留的资源 ID 为 mobileuse_locate_xml_source；检测到冲突则整个变体不打标。

宿主布局按 variant 源目录优先级选择。仓库 AAR 的坐标、归档路径和声明行来自原始依赖，打标使用 AGP 处理后的布局，保留 Jetifier 的 AndroidX 类名替换。插件按组件关联原始归档和 `android-exploded-aar`，无法唯一关联或开标签行发生变化时保留 AGP 的布局。插件逐文件扫描资源声明，不按 XML 文件大小排除布局或变体。

AAPT2 链接时附加 Debug overlay。宿主实际已有其他链接参数时传空 overlay，不改变这些参数或原资源。用于增量链接的摘要是合并 Manifest 的 XML 注释，安装 APK 不改变 Manifest 字段。构建插件与 SDK 需同步更新。SDK 使用 CRC32 检查标记内容，标记缺失、校验失败或与资源配置不符时按系统路径查询。输出精度见[源码定位](../../docs/architecture/runtime.md#android)。

## Kotlin 片段编译

Java 和 Kotlin 应用只需通过 `debugImplementation` 接入支持 [`muse eval`](../../.agents/skills/mobileuse/references/eval.md) 的 MobileUse SDK。运行时模块在可调试应用中自动注册。无需接入额外的构建插件、导出类文件或提供 APK。修改业务代码后按原流程构建和安装应用即可。

开发机需要可在 `PATH` 中执行的 `java`、Kotlin 编译器及 Android SDK。`mused` 使用启动时的环境查找工具，编译过程不访问宿主工程，也不下载依赖。

| 工具 | 查找方式 |
|---|---|
| Kotlin 编译器和标准库 | 指定 `KOTLIN_HOME` 时使用该安装目录。否则先从 `PATH` 中的 `kotlinc` 定位，再查找默认安装位置的 Android Studio 内置编译器 |
| Android 平台与 D8 | 使用 `ANDROID_HOME`、`ANDROID_SDK_ROOT` 或系统默认 SDK 目录。分别选择本机已安装且包含目标 JAR 的最高数字版本 |

非标准安装路径可在启动守护进程前设置 `KOTLIN_HOME` 和 `ANDROID_HOME`。`KOTLIN_HOME` 下应包含 `lib/kotlin-compiler.jar` 和 `lib/kotlin-stdlib.jar`。工具缺失时返回 `COMPILE_ERROR`，用户代码尚未执行。

片段运行时使用设备的 Android API 和应用包含的 Kotlin 标准库。调用较新 API 前需核对运行环境。API 24–25 通过 `DexClassLoader` 写入应用私有缓存目录加载，API 26 使用单个内存 DEX 缓冲区，多个内存 DEX 缓冲区需要 API 27 及以上。定向验收用 `pnpm e2e android --suite eval --device "$SERIAL"`。
