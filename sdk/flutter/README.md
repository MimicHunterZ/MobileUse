# Flutter Debug 接入、实时节点查询与运行态代码执行

接入后，`muse tree` 在同一份快照中展示原生宿主（Android View / iOS UIKit）、Flutter 内容及内嵌的原生视图（`AndroidView` / `UiKitView`），`muse eval` 可在 Android 与 iOS 模拟器 Debug 应用内直接执行 Dart 片段或按需切换到宿主原生运行时。纯原生应用继续使用原有构建命令。引擎生命周期、采集、回填与 Dart 求值机制见 [Flutter 架构](../../docs/architecture/flutter.md)。

## 复制给 Coding Agent

```text
请给当前 Flutter 应用接入 MobileUse，先读工程指引和 Git 状态，识别应用所在的 pubspec.yaml、Flutter 版本、目标平台和依赖来源，保留用户改动。最低 Flutter 3.35、Dart 3.9。不要自行升级工具链或下载模拟器。开发机检查 muse --version；若缺少，使用 Node.js 24+ 安装 @mimichunterz/mobileuse 并执行 muse skill install。不要让宿主构建依赖 CLI。

在 dev_dependencies 下添加 mobileuse_flutter。git.url 为 https://github.com/MimicHunterZ/MobileUse.git，git.path 为 sdk/flutter/mobileuse_flutter，git.ref 用已发布的 v<CLI 版本>（例如 v0.1.1）。运行 flutter pub get，核对 pubspec.lock 的来源和提交。保留现有 SwiftPM 或 CocoaPods 配置，不额外链接原生 MobileUse，不改业务入口。依赖来源冲突时核对 material_ui 和 cupertino_ui 的原有来源，避免覆盖无关依赖。

在已有 Android 测试设备或 iOS 模拟器运行 Debug。用 muse devices 和 muse apps -d "$DEVICE" 核对前台应用，muse lock -d "$DEVICE" 获取 data.lockId。运行 muse tree --lock "$LOCK" -a "$APP_ID" 检查 Flutter 业务控件；用真实引用执行 muse locate @编号 --lock "$LOCK" -a "$APP_ID" 核对 Dart 源码。最后执行 muse unlock --lock "$LOCK" 释放自己的锁。切换构建模式时允许 Flutter 更新插件注册，核对 Release 无调试实现和初始化副作用，汇报变更、设备、实际证据和未验项。
```

## 应用接入

最低版本为 Flutter 3.35.0、Dart 3.9.0，见[插件依赖](mobileuse_flutter/pubspec.yaml)。使用 Flutter 内置控件或从默认 hosted 源安装 `material_ui`、`cupertino_ui` 的应用可在宿主的 `pubspec.yaml` 中添加 Git 开发依赖，按项目锁定已发布的版本。以下以 `v0.1.1` 为例。

```yaml
dev_dependencies:
  mobileuse_flutter:
    git:
      url: https://github.com/MimicHunterZ/MobileUse.git
      ref: v0.1.1
      path: sdk/flutter/mobileuse_flutter
```

执行 `flutter pub get`，核对 `pubspec.lock` 中的提交。仅在本地开发插件时改用下面的路径依赖。

```sh
flutter pub add --dev mobileuse_flutter --path=/path/to/MobileUse/sdk/flutter/mobileuse_flutter
```

无需迁移业务代码或手动注册插件。

### 使用本地或 Git 版 UI 包

插件从 hosted 源声明两个 UI 包。若宿主通过 `path` 或 `git` 引用同名包，Pub 会因来源冲突而拒绝解析。请在添加插件前，将每个非默认来源的依赖声明复制到宿主根目录 `pubspec.yaml` 的 `dependency_overrides` 下。仅本地调试时可写入同目录的 `pubspec_overrides.yaml`。

例如，宿主已通过 `../theme` 引用本地 `material_ui` 时，可使用以下配置。

```yaml
dependency_overrides:
  material_ui:
    path: ../theme
```

Git 依赖保留原声明的 `git` 块，包括 URL、固定版本的 `ref` 和仓库内的 `path`（如有）。覆盖会影响整棵依赖树，请核对实际包版本满足宿主和插件的约束，运行 `flutter pub get` 并检查 `pubspec.lock` 中的来源与版本。验证步骤见[独立 UI 包验收](../../e2e/README.md#flutter-独立-ui-包)。

### Android（API 24+）

Debug 构建直接编译仓库内的 Android SDK 源码。AndroidX Startup 启动 SDK，ServiceLoader 加载 FlutterProvider。Flutter 自动注册每个引擎的采集通道，应用自行初始化 Binding。旧版接入需移除手动配置的 AAR、JAR、Dart 导入与 `installMobileUse()`，执行 `flutter clean` 后重新构建。

[插件构建脚本](mobileuse_flutter/android/build.gradle.kts)以 JVM 17 为目标，需安装 Android SDK Platform 35。宿主的 JDK 还需满足其 Gradle 和 Android Gradle Plugin（AGP）要求。

AGP 8 或关闭内置 Kotlin 的 AGP 9 工程需在宿主提供 `org.jetbrains.kotlin.android`，标准 Flutter 模板已配置。Flutter 3.35.0 支持最低 Kotlin Gradle Plugin 1.8.10，已有 1.8.22 或 1.9.x 工程无需为接入 MobileUse 升级 Kotlin。使用较新 Flutter 时遵循对应工具链的版本要求。启用 AGP 9 内置 Kotlin 时无需额外应用 Kotlin 插件。

保留 `--dev`，让 Flutter 从 Release 依赖图中排除插件。切换构建模式时使用 `flutter build apk --debug` 或 `flutter build apk --release`。在 Flutter 3.47.6 中，`--no-pub` 会复用上次的原生注册文件，可能导致 Release 编译失败或 Debug 缺少插件注册。

### iOS 模拟器（iOS 16+，SwiftPM / CocoaPods）

宿主的 iOS Deployment Target 至少为 15.0。Flutter 3.35 默认使用 CocoaPods，3.47.6 和 3.50.3 默认使用 SwiftPM。插件跟随宿主的构建方式。

- 启用 SwiftPM 时，`mobileuse_flutter` 通过 [Package.swift](mobileuse_flutter/ios/mobileuse_flutter/Package.swift) 直接依赖仓库根 [Package.swift](../../Package.swift)。
- 禁用 SwiftPM 或使用 Add-to-App Flutter Module 时，Flutter 自动加载 [mobileuse_flutter.podspec](mobileuse_flutter/ios/mobileuse_flutter.podspec)，在 `pod install` 阶段复用仓库 iOS SDK 源码，兼容 `use_frameworks!`、`use_frameworks! :linkage => :static` 与 `use_modular_headers!`。
- 两种方式均在插件注册时自动挂接 `FlutterProvider` 并启动模拟器监听；真机和 Release 构建下编译为空壳入口、不启动服务。
- 使用 `flutter run` 启动 iOS 模拟器时，`TRACK_WIDGET_CREATION` 默认为 `true`。若使用离线命令 `flutter build ios --simulator --debug`，Flutter 工具默认写入 `TRACK_WIDGET_CREATION=false`，需在 `ios/Flutter/Debug.xcconfig` 或 Xcode 构建参数中设置 `TRACK_WIDGET_CREATION=true`，否则本地创建位置与外层控件动作归属不会生效。
- SwiftPM 和 CocoaPods 的 Release 产物可能保留注册空壳或兼容符号。检查标准为没有采集、求值或监听实现，参见[版本接入验收](../../e2e/flutter/git-release.ts)。插件通过 Git 子目录分发。

## 查询

取得设备锁后运行 `muse tree --format yaml`，读取 YAML 中的 `snapshotId` 和 `snapshotPath`。压缩树保留业务分组、独立动作和禁用控件。`+N folded` 表示已折叠的节点数。使用 `muse find --class InkWell` 搜索内部节点，将结果里的引用传给 `muse tree @ref --full`。三次查询分别采集，存活的同一 Element 复用编号。

采集取消或超时保留原引用。断连或 Element 销毁后，从 `tree` 或 `find` 取得新引用，详见[引用与恢复](../../.agents/skills/mobileuse/references/tree.md#引用与恢复)。

引擎启动时若收到 `NOT_FOUND: Flutter snapshot channel not ready`，待首帧显示后重新采集。采集超时返回 `TIMEOUT`。同一次采集允许不同框架之间存在帧差。输入、焦点和滚动能力的判断见 [Flutter 采集规则](../../docs/architecture/flutter.md#3-dart-子树)。

## 源码定位

在同一设备锁和前台应用下执行 `muse tree`，再用 `muse locate @12` 查询当前引用。Android 和 iOS 模拟器都需要启用 Widget 创建追踪。关闭追踪时仍可采集树，定位返回 `unavailable`。位置取自构建时的 Dart 文件，宿主无需连接 VM Service。创建层级、框架内部控件和引擎重建行为见[源码定位](../../docs/architecture/runtime.md#flutter)。

## 运行态代码执行（eval）

无需新增依赖或修改业务代码，接入上述 `mobileuse_flutter` 开发依赖后，`runtime.flutterResolve` 与 `runtime.flutterRelease` 能力会自动注册。已接入该插件的应用默认将无绑定内联 `muse eval` 路由到 Flutter（Dart）运行时，也支持通过 `--runtime native` 或 `.kt`/`.swift` 文件切换到宿主原生运行时。

- **独立零源码模式**：直接启动的 Debug 包无需开启 `flutter run` / `flutter attach`，开发机按目标应用的 Dart 版本与 `kernel_blob.bin` 格式号在 `MUSE_FLUTTER_ROOT`、`FLUTTER_ROOT`、`PATH` 及 FVM/版本管理器目录自动匹配本机 Flutter SDK。
- **外部调试协同模式**：正在使用 `flutter run` / `flutter attach` 调试时，`muse eval` 自动跟随 DDS 重定向并复用外部编译服务（支持热重载后的最新代码），单次短连接结束即关闭，不干扰热重载与后续附着。
- **平台与参数契约**：Android 支持后台执行，iOS 模拟器要求应用处于前台；4 变量绑定（`self`、`state`、`widget`、`renderObject`）、`--library` 跨库匹配、多引擎消歧与错误码语义见 [eval 命令契约](../../.agents/skills/mobileuse/references/eval.md)。

## 设备验收

从仓库根目录运行[设备测试](../../e2e/README.md)。测试会构建并安装所选平台的 [Flutter 示例](../../demos/flutter/)。使用 Node.js 24、ImageMagick 7。Android 需要 arm64 设备、JDK 21 和 Android SDK，Release 检查另需 `apkanalyzer` 和 `unzip`。Flutter 版本矩阵见 [CI](../../.github/workflows/ci.yml)，其中[独立 UI 包用例](ui_packages_test/test/snapshot_test.dart)验证应用控件的字段和动作归属。

```sh
pnpm e2e flutter --platform android --device "$SERIAL"
pnpm e2e flutter --platform android --device "$SERIAL" --suite eval
pnpm e2e flutter --platform android --suite release
pnpm review flutter --platform android --device "$SERIAL"
```

[输入用例](../../e2e/flutter/input.e2e.ts)在两个宿主复用相同的 CLI 操作，核对部分裁剪、透明覆盖、同位置子树替换、双引擎重建和触摸回调，iOS 另测旋转。[快照用例](../../e2e/flutter/catalog.e2e.ts)覆盖分组与搜索、焦点、Material 和 Cupertino 语义、滚动边界、弹层与遮挡、原生混排、引擎替换、切页和超时恢复。[求值用例](../../e2e/flutter/eval.e2e.ts)在 Android 与 iOS 模拟器双端覆盖 4 变量绑定、冻结快照不变性、`--library` 跨库、跨短连接句柄、`>64 KB` 分片直读、全边界编码、错误分类、原生/Flutter 路由与多引擎消歧、平台前后台行为，以及真实 `flutter attach`（DDS 302）协同共存与热重载。使用 `--suite input`、`--suite catalog` 或 `--suite eval` 单独执行。[像素校验](../../e2e/flutter/pixels.ts)测量截图中的原生控件与缩放色块，坐标和尺寸允许误差 2 px。

### iOS 模拟器验收

在 Apple Silicon Mac 上启动 iOS 16 或更高版本模拟器。[示例脚本](../../demos/flutter/build-ios.sh)默认选择 SwiftPM，按 Flutter revision 和链接方式隔离构建目录，避免切换 SDK 时复用旧的 Xcode 预编译模块。已验证 Xcode 26.6、CocoaPods 1.17 和 iOS 16.0、26.5。

```sh
pnpm e2e flutter --platform ios --device "$UDID"
pnpm e2e flutter --platform ios --device "$UDID" --suite eval
MUSE_IOS_FLUTTER_PM=cocoapods pnpm e2e flutter --platform ios --device "$UDID"
MUSE_IOS_FLUTTER_PM=cocoapods MUSE_IOS_COCOAPODS_LINKAGE=static pnpm e2e flutter --platform ios --device "$UDID"
pnpm review flutter --platform ios --device "$UDID"
```

CocoaPods 安装前用 `otool -L` 和内嵌框架核对链接方式，用 `nm` 检查插件类与 `PodsDummy_mobileuse_flutter` 符号。iOS 还会验证缺失的原生视图 ID 后续可以创建、300 层 Flutter 组件采集及 `includeHidden` 对遮挡引用的影响。报告写入本次运行的 `artifacts/<run>/review.html`。
