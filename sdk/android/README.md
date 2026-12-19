# Android SDK 接入

## Debug XML 源码位置

在 App 保留原有的 Debug SDK 依赖。需要精确 XML 位置时，再加载 MobileUse checkout 中的构建插件：

1. 在宿主 settings 的 pluginManagement 中加入 includeBuild，指向 MobileUse 的 sdk/android/xml-locate-plugin 目录。
2. 在应用模块的 plugins 中应用 io.github.mimichunterz.mobileuse.xml-locate。重新构建并安装原有 Debug 变体；CLI 仍使用 muse tree → muse locate。

构建插件只负责产生 XML 来源证据，SDK 不运行任何构建代码。仅支持已验的 AGP 8.11.1、9.4.0 及 SDK Build Tools 35.0.0 或 36.0.0。宿主只使用 SDK、没有接插件也能使用系统路径。无需改独立资源生成器；Release 不接入。

这个入口只标记已知优先级唯一的应用 XML 或能确定归属的仓库 AAR。普通 default / land / port 布局参与；其他限定符不标记。布局别名、同名库布局、无法确认 AAR 集合的本地项目混合依赖、Data Binding、动态功能模块、命名空间资源、ANDROID_AAPT_IGNORE 与其他 AAPT 链接参数不做未经验证的覆盖。如果宿主用 project() 直接引用本地 Gradle 模块、公开产物不能完整覆盖它的资源，整个 Debug 变体不打标。这也包括仓库 Demo 的默认 project() SDK 接入。使用仓库发布的 SDK AAR 或明确的本地 AAR 文件可走已验路径。保留的资源 ID 为 mobileuse_locate_xml_source；检测到冲突则整个变体不打标。

构建按公开 variant 源目录优先级读原始 XML，AAPT2 链接附加一份 Debug-only overlay，而不向资源合并器注册同名目录。宿主实际已有其他链接参数时传空 overlay，不改变这些参数或原资源。用于增量链接的摘要是合并 Manifest 的 XML 注释，安装 APK 不改变 Manifest 字段。Android SDK 查到的标记损坏、不符实际资源配置或不存在时自动降级；输出精度见[源码定位](../../docs/commands/locate.md)。
