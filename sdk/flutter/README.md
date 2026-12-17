# Debug 接入 Flutter 只读快照

接入后，`muse tree` 在同一份快照中展示原生宿主（Android View / iOS UIKit）、Flutter 内容及内嵌的原生视图（`AndroidView` / `UiKitView`）。纯原生应用继续使用原有构建命令。引擎生命周期、采集和回填见 [Flutter 快照架构](../../docs/architecture/flutter.md)。

## 应用接入

在宿主工程中添加一个开发依赖，路径指向完整仓库中的插件目录。

```sh
flutter pub add --dev mobileuse_flutter --path=/path/to/MobileUse/sdk/flutter/mobileuse_flutter
```

### Android（API 26+）

Debug 构建直接编译仓库内的 Android SDK 源码。AndroidX Startup 启动 SDK，ServiceLoader 加载 FlutterProvider。Flutter 自动注册每个引擎的采集通道，应用自行初始化 Binding。旧版接入需移除手动配置的 AAR、JAR、Dart 导入与 `installMobileUse()`，执行 `flutter clean` 后重新构建。

保留 `--dev`，让 Flutter 从 Release 依赖图中排除插件。切换构建模式时使用 `flutter build apk --debug` 或 `flutter build apk --release`。在 Flutter 3.47.6 中，`--no-pub` 会复用上次的原生注册文件，可能导致 Release 编译失败或 Debug 缺少插件注册。

### iOS 模拟器（iOS 16+，SwiftPM / CocoaPods）

在标准 Flutter 工程（SwiftPM 或 CocoaPods）以及 Add-to-App Flutter Module 中，添加上述开发依赖即可，宿主无需修改业务代码、`Podfile` 或 `-ObjC`：

- 启用 SwiftPM（Flutter 3.47.6 默认开启）时，`mobileuse_flutter` 通过 [Package.swift](mobileuse_flutter/ios/mobileuse_flutter/Package.swift) 直接依赖仓库根 [Package.swift](../../Package.swift)。
- 禁用 SwiftPM 或使用 Add-to-App Flutter Module 时，Flutter 自动加载 [mobileuse_flutter.podspec](mobileuse_flutter/ios/mobileuse_flutter.podspec)，在 `pod install` 阶段复用仓库 iOS SDK 源码，兼容 `use_frameworks!`、`use_frameworks! :linkage => :static` 与 `use_modular_headers!`。
- 两种方式均在插件注册时自动挂接 `FlutterProvider` 并启动模拟器监听；真机和 Release 构建下编译为空壳入口、不启动服务。
- 使用 `flutter run` 启动 iOS 模拟器时，`TRACK_WIDGET_CREATION` 默认为 `true`。若使用离线命令 `flutter build ios --simulator --debug`，Flutter 工具默认写入 `TRACK_WIDGET_CREATION=false`，需在 `ios/Flutter/Debug.xcconfig` 或 Xcode 构建参数中设置 `TRACK_WIDGET_CREATION=true`，否则本地创建位置与外层控件动作归属不会生效。
- 当前版本面向 Debug iOS 模拟器；iOS Release 依赖过滤与插件对外发布改造待后续补齐。

## 查询

取得设备锁后运行 `muse tree --format yaml`，读取 YAML 中的 `snapshotId` 和 `snapshotPath`。压缩树保留业务分组、独立动作和禁用控件。`+N folded` 表示已折叠的节点数。使用 `muse find --class InkWell` 搜索内部节点，将结果里的引用传给 `muse tree @ref --full`。三个视图共用相同的快照和编号。

执行不带引用的 `muse tree` 会请求刷新。排队或查找 App 期间取消请求，旧引用仍有效。刷新开始后的失效规则见 [引用与文件](../../docs/commands/tree.md#2-引用与文件)。

引擎启动时若收到 `NOT_FOUND: Flutter snapshot channel not ready`，待首帧显示后重新采集。采集超时返回 `TIMEOUT`。同一次采集允许不同框架之间存在帧差。输入、焦点和滚动能力的判断见 [Flutter 采集规则](../../docs/architecture/flutter.md#3-dart-子树)。

## 设备验收

验证环境为 Flutter 3.47.6、Android API 37 arm64、JDK 21、Node.js 24、pnpm 和 ImageMagick 7。确保 `adb`、`flutter`、`magick`、`apkanalyzer`、`unzip` 在 PATH 中。连接一台 arm64 设备，或通过 `MUSE_E2E_DEVICE` 指定设备序列号。

```sh
pnpm install --frozen-lockfile
(cd sdk/android && ./gradlew testDebugUnitTest :demo-app:assembleDebug)
bash e2e/flutter/build.sh
MUSE_E2E_FLUTTER=1 pnpm e2e:android
MUSE_E2E_DEVICE="<Android 设备序列号>" python3 -Bu e2e/flutter/tap.py
node e2e/flutter/check-release.mjs
```

[引用点击验收](../../e2e/flutter/tap.py)在两个宿主复用同一组 CLI 用例。分别核对部分裁剪、透明覆盖、独立动作、同位置子树替换和双引擎重建的实际回调，iOS 另测旋转。混排用例对照坐标点击与引用点击，覆盖 Flutter 多层遮挡、完全拦截、触摸穿透、缩放、滚动后重采及原生浮层覆盖 Flutter 按钮。日志按次记录快照、目标和遮挡者的编号与范围、实际落点和新增回调。两端分别设置设备变量。

测试通过独立的 `MUSE_HOME` 启动真实守护进程，安装原生和 Flutter 两个 Debug 应用。Flutter 场景覆盖分组、默认与显式焦点、Material 与 Cupertino、自定义语义、横纵滚动边界、无动作遮罩、弹窗、底部面板、浮层、透明遮挡、混排、Flutter 滚动视口对原生子控件的裁剪、双引擎及延迟重建、自定义 Binding 和 Zone、切页及超时恢复。截图测试分别测量原生控件和缩放色块的像素范围，允许误差为 2 px。

### iOS 模拟器验收

验证环境为 macOS（Apple Silicon）、Xcode 26.6、CocoaPods 1.17、Flutter 3.47.6、Node.js 24、pnpm、ImageMagick 7，以及已启动的 iOS 16.0 或 iOS 26.5 模拟器。

```sh
pnpm run build
# 默认 SwiftPM
MUSE_IOS_SIMULATOR="<已启动的模拟器 UDID>" python3 e2e/flutter/ios.py
MUSE_IOS_SIMULATOR="<已启动的模拟器 UDID>" MUSE_SKIP_FLUTTER_IOS_BUILD=1 python3 -Bu e2e/flutter/tap.py
# CocoaPods（动态框架）
MUSE_IOS_SIMULATOR="<已启动的模拟器 UDID>" MUSE_IOS_FLUTTER_PM=cocoapods python3 e2e/flutter/ios.py
# CocoaPods（静态链接）
MUSE_IOS_SIMULATOR="<已启动的模拟器 UDID>" MUSE_IOS_FLUTTER_PM=cocoapods MUSE_IOS_COCOAPODS_LINKAGE=static python3 e2e/flutter/ios.py
# 生成 iOS 离线评审报告（自动按模拟器系统版本写入 e2e/mobileuse-flutter-ios-<版本>-review.html）
MUSE_IOS_SIMULATOR="<已启动的模拟器 UDID>" node e2e/flutter/review-ios.mjs
```

脚本构建 [iOS Flutter 示例](../../e2e/flutter/build-ios.sh) 并通过真实 `mused` 与 `muse` CLI 依次验证全部 18 个场景（商品分组、表单与焦点、标准与自定义控件、横纵滚动边界、透明触摸拦截、长列表、透明遮挡、弹窗、底部面板、局部浮层、原生与 `UiKitView` 混排、滚动视口裁剪与视口外 `UiKitView`、UIKit 原生浮层遮挡 Flutter、双引擎坐标与延迟重建、切页引用以及超时恢复）。另有独立回归用例，验证查询缺失的原生视图 ID 后仍能以该 ID 创建视图、300 层 Flutter 组件的采集以及 `includeHidden` 开关下的节点和遮挡引用。

三种构建方式均在 `ios.py` 内调用 [像素校验脚本](../../e2e/flutter/pixels.mjs)。混排、双引擎和引擎重建后分别核对每个引擎的原生标签归属及截图边界，双引擎还核对缩放色块，坐标和尺寸允许误差为 2 px。CocoaPods 的动态和静态示例分别构建到 `build/dynamic/` 与 `build/static/`。安装前通过 `otool -L` 和应用内嵌框架核对实际链接方式，再用 `nm` 检查插件类与 CocoaPods 生成的 `PodsDummy_mobileuse_flutter` 符号。复用已有构建产物时也执行这两项检查。

运行 `review-ios.mjs` 可输出 [iOS 16.0 离线报告](../../e2e/mobileuse-flutter-ios-16.0-review.html) 与 [iOS 26.5 离线报告](../../e2e/mobileuse-flutter-ios-26.5-review.html)。

构建两个 Debug APK 后，运行 `node e2e/flutter/review.mjs` 可重新执行 Flutter 用例并生成[离线报告](../../e2e/mobileuse-flutter-demo-review.html)。点击 YAML 的编号定位截图中的节点，点击快照文件名查看同一次采集的完整 JSON。
