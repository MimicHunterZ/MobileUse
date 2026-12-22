# Android SDK 接入

## Debug XML 源码位置

在 App 保留原有的 Debug SDK 依赖。需要精确 XML 位置时，再加载 MobileUse checkout 中的构建插件：

1. 在宿主 settings 的 pluginManagement 中加入 includeBuild，指向 MobileUse 的 sdk/android/xml-locate-plugin 目录。
2. 在应用模块的 plugins 中应用 io.github.mimichunterz.mobileuse.xml-locate。重新构建并安装原有 Debug 变体；CLI 仍使用 muse tree → muse locate。

构建插件只负责产生 XML 来源证据，SDK 不运行任何构建代码。仅支持已验的 AGP 8.11.1、9.4.0 及 SDK Build Tools 35.0.0 或 36.0.0。宿主只使用 SDK、没有接插件也能使用系统路径。无需改独立资源生成器；Release 不接入。

这个入口只标记已知优先级唯一的应用 XML 或能确定归属的仓库 AAR。普通 default / land / port 布局参与；其他限定符不标记。布局别名、同名库布局、无法确认 AAR 集合的本地项目混合依赖、Data Binding、动态功能模块、命名空间资源、ANDROID_AAPT_IGNORE 与其他 AAPT 链接参数不做未经验证的覆盖。如果宿主用 project() 直接引用本地 Gradle 模块、公开产物不能完整覆盖它的资源，整个 Debug 变体不打标。这也包括仓库 Demo 的默认 project() SDK 接入。使用仓库发布的 SDK AAR 或明确的本地 AAR 文件可走已验路径。保留的资源 ID 为 mobileuse_locate_xml_source；检测到冲突则整个变体不打标。

宿主布局按 variant 源目录优先级选择。仓库 AAR 的坐标、归档路径和声明行来自原始依赖，打标使用 AGP 处理后的布局，保留 Jetifier 的 AndroidX 类名替换。插件按组件关联原始归档和 `android-exploded-aar`，无法唯一关联或开标签行发生变化时保留 AGP 的布局。插件逐文件扫描资源声明，不按 XML 文件大小排除布局或变体。

AAPT2 链接时附加 Debug overlay。宿主实际已有其他链接参数时传空 overlay，不改变这些参数或原资源。用于增量链接的摘要是合并 Manifest 的 XML 注释，安装 APK 不改变 Manifest 字段。构建插件与 SDK 需同步更新。SDK 使用 CRC32 检查标记内容，标记缺失、校验失败或与资源配置不符时按系统路径查询。输出精度见[源码定位](../../docs/commands/locate.md)。

## Kotlin 片段编译

Java 和 Kotlin 应用只需通过 `debugImplementation` 接入支持 [`muse eval`](../../docs/commands/eval.md) 的 MobileUse SDK。运行时模块在可调试应用中自动注册。无需接入额外的构建插件、导出类文件或提供 APK。修改业务代码后按原流程构建和安装应用即可。

开发机需要可在 `PATH` 中执行的 `java`、Kotlin 编译器及 Android SDK。`mused` 使用启动时的环境查找工具，编译过程不访问宿主工程，也不下载依赖。

| 工具 | 查找方式 |
|---|---|
| Kotlin 编译器和标准库 | 指定 `KOTLIN_HOME` 时使用该安装目录。否则先从 `PATH` 中的 `kotlinc` 定位，再查找默认安装位置的 Android Studio 内置编译器 |
| Android 平台与 D8 | 使用 `ANDROID_HOME`、`ANDROID_SDK_ROOT` 或系统默认 SDK 目录。分别选择本机已安装且包含目标 JAR 的最高数字版本 |

非标准安装路径可在启动守护进程前设置 `KOTLIN_HOME` 和 `ANDROID_HOME`。`KOTLIN_HOME` 下应包含 `lib/kotlin-compiler.jar` 和 `lib/kotlin-stdlib.jar`。工具缺失时返回 `COMPILE_ERROR`，用户代码尚未执行。

片段运行时使用设备的 Android API 和应用包含的 Kotlin 标准库。调用较新 API 前需核对运行环境。API 24–25 通过 `DexClassLoader` 写入应用私有缓存目录加载，API 26 使用单个内存 DEX 缓冲区，多个内存 DEX 缓冲区需要 API 27 及以上。定向验收用 `pnpm e2e android --suite eval --device "$SERIAL"`。
