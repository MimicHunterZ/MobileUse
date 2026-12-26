# Android SDK 接入

通过 Maven Central 将 MobileUse 接入原生 Android 应用。支持 View、Jetpack Compose 及两者混排，Android 7.0（API 24）及以上的真机和模拟器。SDK 通过 AndroidX Startup 在 Debug 应用的主进程自动初始化，不需要修改业务入口。Flutter 宿主请使用 [Flutter 插件](../flutter/README.md)，不要重复添加原生 SDK。

## 接入 Debug 构建

### 环境与版本

- 保留工程现有的 Gradle、AGP、Kotlin、minSdk、版本目录和构建变体；不为接入擅自升级工具链或提高最低系统版本。
- 准备可通过 ADB 连接的 Android 设备或模拟器。SDK、Compose 扩展和 XML 插件使用同一发布版本。

### View

确保工程实际生效的依赖仓库包含 `mavenCentral()`。在目标 App 模块添加 Debug 依赖，沿用工程的 Gradle DSL 或版本目录。以下示例使用 Kotlin DSL。

```kotlin
dependencies {
    debugImplementation("io.github.mimichunterz:mobileuse-sdk:0.1.2")
}
```

### Compose

在上述依赖基础上加入 Compose 扩展。保留现有 Compose UI 依赖；把示例中的 `ui-tooling-data` 版本替换为宿主 Compose UI 的实际版本。它用于提供 Compose 检查和源码定位信息。

```kotlin
dependencies {
    debugImplementation("io.github.mimichunterz:mobileuse-compose:0.1.2")
    debugImplementation("androidx.compose.ui:ui-tooling-data:1.7.8")
}

android {
    packaging.resources.merges += "META-INF/services/io.github.mimichunterz.mobileuse.core.NodeProvider"
}
```

存在多个 NodeProvider 时需要合并服务注册文件，避免打包时丢失采集器。

## 验证接入

构建并运行 Debug 变体，确认前台应用可被发现，能够读取真实业务控件；启用源码定位时，核对返回位置与实际源文件。

持锁执行 `mobileuse logs --mark --app <applicationId>`。`data.state` 为 `active` 后，可按 `data.endCursor` 回查该进程写入 logcat 的业务日志。多进程应用分别在需要调试的进程初始化 SDK，再用 `<applicationId>:<pid>` 选择目标。详见[日志查询](../../.agents/skills/mobileuse/references/logs.md)。

### Release 隔离

构建宿主 Release 变体，核对实际 Release runtime classpath、合并 Manifest 和 APK。Release 中不应包含 MobileUse 调试 SDK、初始化器、Provider 服务声明或调试实现。如果启用了 XML 定位插件，还须确认 APK 内没有 `MOBILEUSE_XML_2|` 源码标记（包括 UTF-16LE 编码）。允许其他业务依赖使用 AndroidX Startup；不应删除宿主原本需要的初始化器。

可用 Gradle 的依赖报告和 APK Analyzer 查看 DEX、Manifest 及资源，在可用测试设备上按 Debug → Release → Debug 验证：Debug 能被发现，Release 不提供调试服务。

## Debug XML 源码位置

XML 精确行号为选配功能，不影响基础采集。需要原始文件和行号时，保留 Debug SDK 依赖，在 `settings.gradle.kts` 的 `pluginManagement.repositories` 中加入 `mavenCentral()`。在应用模块已有的 `plugins` 块中添加以下声明。

```kotlin
id("io.github.mimichunterz.mobileuse.xml-locate") version "0.1.2"
```

重新构建并安装 Debug 变体，验证 XML 源码位置。

构建插件只负责产生 XML 来源证据，SDK 不运行任何构建代码。仅支持已验的 AGP 8.11.1、9.4.0 及 SDK Build Tools 35.0.0 或 36.0.0。宿主只使用 SDK、没有接插件也能使用系统路径。无需改独立资源生成器；Release 不接入。

这个入口只标记已知优先级唯一的应用 XML 或能确定归属的仓库 AAR。普通 default / land / port 布局参与；其他限定符不标记。布局别名、同名库布局、无法确认 AAR 集合的本地项目混合依赖、Data Binding、动态功能模块、命名空间资源、ANDROID_AAPT_IGNORE 与其他 AAPT 链接参数不做未经验证的覆盖。如果宿主用 project() 直接引用本地 Gradle 模块、公开产物不能完整覆盖它的资源，整个 Debug 变体不打标。这也包括仓库 Demo 的默认 project() SDK 接入。使用仓库发布的 SDK AAR 或明确的本地 AAR 文件可走已验路径。保留的资源 ID 为 mobileuse_locate_xml_source；检测到冲突则整个变体不打标。

构建插件与 SDK 需同步更新。标记缺失、校验失败或与资源配置不符时，API 29+ 可回查系统布局资源，API 24–28 返回不可用；系统编译行号仅作候选，不等同于源码的精确行。

## Kotlin 片段编译

Kotlin 运行态求值不需要额外的宿主依赖、构建插件或导出的类文件。修改业务代码后按原流程构建和安装应用即可。

开发机需要可在 `PATH` 中执行的 `java`、Kotlin 编译器及 Android SDK。`mobileuse-daemon` 使用启动时的环境查找工具，编译过程不访问宿主工程，也不下载依赖。

| 工具 | 查找方式 |
|---|---|
| Kotlin 编译器和标准库 | 指定 `KOTLIN_HOME` 时使用该安装目录。否则先从 `PATH` 中的 `kotlinc` 定位，再查找默认安装位置的 Android Studio 内置编译器 |
| Android 平台与 D8 | 使用 `ANDROID_HOME`、`ANDROID_SDK_ROOT` 或系统默认 SDK 目录。分别选择本机已安装且包含目标 JAR 的最高数字版本 |

非标准安装路径可在启动守护进程前设置 `KOTLIN_HOME` 和 `ANDROID_HOME`。`KOTLIN_HOME` 下应包含 `lib/kotlin-compiler.jar` 和 `lib/kotlin-stdlib.jar`。工具缺失时返回 `COMPILE_ERROR`，用户代码尚未执行。

片段运行时使用设备的 Android API 和应用包含的 Kotlin 标准库。调用较新 API 前需核对运行环境。
