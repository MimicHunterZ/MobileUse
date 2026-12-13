# Android Debug 接入 Flutter 只读快照

接入后，`muse tree` 在同一份快照中展示 Android 宿主、Flutter 内容及内嵌的原生视图。纯原生应用继续使用原有构建命令。引擎生命周期、采集和回填见 [Flutter 快照架构](../../docs/architecture/flutter.md)。

## 应用接入

Android 最低 API 26。在宿主工程中添加一个开发依赖，路径指向完整仓库中的插件目录。

```sh
flutter pub add --dev mobileuse_flutter --path=/path/to/MobileUse/sdk/flutter/mobileuse_flutter
```

Debug 构建直接编译仓库内的 Android SDK 源码。AndroidX Startup 启动 SDK，ServiceLoader 加载 FlutterProvider。Flutter 自动注册每个引擎的采集通道，应用自行初始化 Binding。旧版接入需移除手动配置的 AAR、JAR、Dart 导入与 `installMobileUse()`，执行 `flutter clean` 后重新构建。

保留 `--dev`，让 Flutter 从 Release 依赖图中排除插件。切换构建模式时使用 `flutter build apk --debug` 或 `flutter build apk --release`。在 Flutter 3.47.6 中，`--no-pub` 会复用上次的原生注册文件，可能导致 Release 编译失败或 Debug 缺少插件注册。

## 查询

取得设备锁后运行 `muse tree`，读取 YAML 中的 `snapshotId` 和 `snapshotPath`。压缩树保留业务分组、独立动作和禁用控件。`+N folded` 表示已折叠的节点数。使用 `muse find --class InkWell` 搜索内部节点，将结果里的引用传给 `muse tree @ref --full`。三个视图共用相同的快照和编号。

执行不带引用的 `muse tree` 会请求刷新。排队或查找 App 期间取消请求，旧引用仍有效。刷新开始后的失效规则见 [引用与文件](../../docs/commands/tree.md#2-引用与文件)。

引擎启动时若收到 `NOT_FOUND: Flutter snapshot channel not ready`，待首帧显示后重新采集。采集超时返回 `TIMEOUT`。同一次采集允许不同框架之间存在帧差。输入、焦点和滚动能力的判断见 [Flutter 采集规则](../../docs/architecture/flutter.md#3-dart-子树)。

## 设备验收

验证环境为 Flutter 3.47.6、Android API 37 arm64、JDK 21、Node.js 24、pnpm 和 ImageMagick 7。确保 `adb`、`flutter`、`magick`、`apkanalyzer`、`unzip` 在 PATH 中。连接一台 arm64 设备，或通过 `MUSE_E2E_DEVICE` 指定设备序列号。

```sh
pnpm install --frozen-lockfile
(cd sdk/android && ./gradlew testDebugUnitTest :demo-app:assembleDebug)
bash e2e/flutter/build.sh
MUSE_E2E_FLUTTER=1 pnpm e2e:android
node e2e/flutter/check-release.mjs
```

测试通过独立的 `MUSE_HOME` 启动真实守护进程，安装原生和 Flutter 两个 Debug 应用。Flutter 场景覆盖分组、默认与显式焦点、Material 与 Cupertino、自定义语义、横纵滚动边界、无动作遮罩、弹窗、底部面板、浮层、透明遮挡、混排、Flutter 滚动视口对原生子控件的裁剪、双引擎及延迟重建、自定义 Binding 和 Zone、切页及超时恢复。截图测试分别测量原生控件和缩放色块的像素范围，允许误差为 2 px。

构建两个 Debug APK 后，运行 `node e2e/flutter/review.mjs` 可重新执行 Flutter 用例并生成[离线报告](../../e2e/mobileuse-flutter-demo-review.html)。点击 YAML 的编号定位截图中的节点，点击快照文件名查看同一次采集的完整 JSON。
