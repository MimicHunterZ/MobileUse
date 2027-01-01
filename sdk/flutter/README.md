# Flutter SDK 接入

通过 Flutter 开发依赖接入 MobileUse，无需修改业务入口或额外添加原生 SDK。

## 应用接入

- Flutter 3.35+、Dart 3.9+。
- Android API 24+ 真机或模拟器；iOS 16+ 模拟器（宿主 deployment target ≥ 15）。

在 App 或 Module 的 `pubspec.yaml` 中添加一个 Git 开发依赖。外部项目只支持与 CLI 同版、已完成发布的 Git 标签。`main` 和任意未发布提交不保证能直接构建。插件目前不通过 pub.dev 分发。

```yaml
dev_dependencies:
  mobileuse_flutter:
    git:
      url: https://github.com/MimicHunterZ/MobileUse.git
      ref: v0.2.0
      path: sdk/flutter/mobileuse_flutter
```

执行 `flutter pub get`，核对 `pubspec.lock` 中的来源和提交。Flutter 会自动注册插件，保留宿主原有的依赖管理和工具链。

### 使用本地或 Git 版 UI 包

若项目通过 `path` 或 `git` 引用 `material_ui`、`cupertino_ui`，Pub 会报告与插件所用的 hosted 来源冲突。将现有非默认来源复制到宿主的 `dependency_overrides`（仅本地调试可写入 `pubspec_overrides.yaml`）。

```yaml
dependency_overrides:
  material_ui:
    path: ../theme
```

Git 依赖应保留原 URL、固定 ref 和子目录 path。覆盖会影响整棵依赖树，确认版本满足宿主和插件约束，再运行 `flutter pub get` 并核对锁文件。使用 Flutter 内置控件或默认 hosted 源时无需此配置。

### Android（API 24+）

用 `mobileuse --version` 核对协议。以下 Kotlin 基线和求值安装步骤适用于协议 2。旧版差异见 [ADR 0026](../../docs/adr/0026-android-kotlin-toolchain.md#升级边界)，仓库内验证见[本地开发](../../docs/development.md#sdk-本地开发接入)。

- 安装 Android SDK Platform 35。插件以 JVM 17 为目标，JDK 需同时满足宿主 Gradle/AGP 要求。
- 宿主使用外置 Kotlin Gradle Plugin（KGP）时下限为 2.0.0。AGP 9 内置 Kotlin 无需额外应用插件。具体 Flutter、AGP 或业务依赖有更高要求时沿用更高下限。Flutter 3.35.0 配 KGP 2.0.0 可以构建，但 Flutter 会提示将来需要升级。
- 确保 Gradle 能从 `mavenCentral()` 解析依赖。[插件](mobileuse_flutter/android/build.gradle.kts)按 Git 标签对应的版本自动引入 `io.github.mimichunterz:mobileuse-sdk` 和 `io.github.mimichunterz:mobileuse-flutter`，仅用于 Debug。宿主提供 Flutter 引擎并编译 Java 注册入口，沿用自己的 Kotlin 编译器和标准库。
- **旧工程迁移**。Flutter 3.35 仍受支持。使用 KGP 1.8.10、1.9.x 等 Kotlin 1.x 的项目需自行升级，检查 `android/settings.gradle(.kts)`、版本目录或旧工程的 `ext.kotlin_version`，在 `android/` 下[核对接入前后的 stdlib](../android/README.md#核对-kotlin-依赖)。无需因此提高 Android API 下限。
- 仅在 Android 宿主执行 Kotlin 时需[安装求值工具链](../android/README.md#kotlin-片段编译)。无目标的 Dart 求值仍走 Flutter，主动选择 Kotlin 时用 `--runtime native`。
- 若曾手动接入旧版 AAR、JAR、Dart 导入或 `installMobileUse()`，先移除旧接入，执行 `flutter clean` 后重新构建。

若 `flutter pub get` 成功但 Gradle 报缺包，请核对 Git 标签、[发布状态](../../docs/release.md#跟踪和验证)和 Maven Central 的可访问性。标签可能先于 Maven 产物可见。若提示 `Expected MobileUse …, resolved …`，检查报错坐标的版本约束和强制选版规则，移除冲突来源。不要用其他版本的 AAR 补齐。

若 Debug 构建成功但 `mobileuse apps` 找不到已启动的应用，检查宿主的 Gradle `exclude` 规则是否排除了必需模块。排除 `mobileuse-sdk` 会丢失 [AndroidX Startup 初始化入口](../android/mobileuse-sdk/src/main/AndroidManifest.xml)。

### iOS 模拟器（iOS 16+，SwiftPM / CocoaPods）

沿用现有 SwiftPM 或 CocoaPods（包括 Add-to-App），不需要额外链接原生 MobileUse。Flutter 3.35 默认使用 CocoaPods，3.47.6 和 3.50.3 默认使用 SwiftPM。兼容 `use_frameworks!`、`use_frameworks! :linkage => :static` 与 `use_modular_headers!`。

需要源码定位时，Android 和 iOS 均须开启 Widget 创建追踪。普通 `flutter run` 的 Debug 启动默认开启；iOS 离线命令 `flutter build ios --simulator --debug` 默认关闭，需在 `ios/Flutter/Debug.xcconfig` 或 Xcode 构建参数中设置 `TRACK_WIDGET_CREATION=true`。关闭追踪可采集 UI，但源码位置不可用，外层控件动作归属也受影响。

## 验证接入

在已有设备或模拟器运行 Debug 应用，确认能读取真实 Flutter 控件和原生混排结构；开启 Widget 创建追踪时核对源码位置。独立 Dart 求值需要开发机安装与 App 匹配的 Flutter SDK，不需要为求值增加宿主依赖。

切换 Debug → Release → Debug 时，不使用 `--no-pub` 复用旧注册文件。Android Release 和 Profile 的依赖图、DEX、Manifest 和 Dart AOT 中不应包含调试实现。Profile 若仍注册插件，仅执行空入口。iOS Release 与真机允许保留无功能注册空壳，但不得运行调试服务。再次运行 Debug 应用，确认 MobileUse 可正常发现和采集。
