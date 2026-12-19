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

[`muse eval`](../../docs/commands/eval.md) 使用本机 JDK、Kotlin 编译器和 Android Build Tools。应用用 `debugImplementation` 接入当前 SDK，保持 APK 可调试。编译器和 D8 只在开发机运行。使用仓库 Demo 时，在仓库根目录准备一次平台配置即可查询平台对象、使用标准库或通过反射访问宿主。

```sh
sdk/android/gradlew -p sdk/android :demo-app:prepareMobileUseEval
export MUSE_EVAL_BUILD="$PWD/demos/android/build/mobileuse/eval/platform/profile.json"
muse eval 'app.packageName'
```

直接引用业务类型时，在宿主的 `pluginManagement` 中通过 `includeBuild` 引入本仓库的 `sdk/android/eval-plugin`，在应用模块的 `plugins` 中应用 `io.github.mimichunterz.mobileuse.eval`。Demo 已配置。执行该应用模块的 `prepare<变体名>MobileUseEval`，使用同次构建的 APK 和对应的配置。

```sh
sdk/android/gradlew -p sdk/android :demo-app:prepareDebugMobileUseEval
adb -s "$SERIAL" install -r demos/android/build/outputs/apk/debug/demo-app-debug.apk
adb -s "$SERIAL" shell am start -W -n io.github.mimichunterz.mobileuse.demo/.MainActivity
export MUSE_EVAL_BUILD="$PWD/demos/android/build/mobileuse/eval/debug/profile.json"
muse eval 'io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity.Companion'
```

插件为 `debug` 构建类型的每个变体分别注册任务，导出到应用模块的 `build/mobileuse/eval/<变体名>/`。配置包含本机路径。更换 SDK 或 Gradle 缓存位置后重新生成。宿主配置使用 `ScopedArtifact.CLASSES` 的 `Scope.ALL`，保存 Java、Kotlin 及依赖类副本和当前变体 APK 摘要。片段仅打包自身编译产物。更新宿主后重新导出并安装对应 APK，版本不匹配会在执行前拒绝。平台配置不依赖应用 APK。

本仓库使用 JDK 21、AGP 8.11.1、Kotlin 2.1.20。API 26 通过单个缓冲区加载 DEX，多个 DEX 需要 API 27 及以上。定向验收用 `pnpm e2e android --suite eval --device "$SERIAL"`。
