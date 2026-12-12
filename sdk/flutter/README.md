# Android Debug 接入 Flutter 只读快照

接入后，`muse tree` 在同一份快照中展示 Android 宿主、Flutter 内容及内嵌的原生视图。纯原生应用继续使用原有构建命令。

## 应用接入

1. 在 Flutter 工程中添加本地包，将路径替换为本机仓库路径。

   ```sh
   flutter pub add mobileuse_flutter --path=/path/to/MobileUse/sdk/flutter/mobileuse_flutter
   ```

2. 每个引擎的 Dart 入口在 `runApp` 前调用一次安装函数。函数仅在断言开启时启用语义并注册 MethodChannel。

   ```dart
   import 'package:mobileuse_flutter/mobileuse_flutter.dart';

   void main() {
     installMobileUse();
     runApp(const MyApp());
   }
   ```

3. Android 最低 API 26。将 `FLUTTER_ROOT` 指向宿主使用的 Flutter SDK，在仓库根目录构建匹配该引擎版本的 Android 库。

   ```sh
   engine="$(cat "$FLUTTER_ROOT/bin/cache/engine.stamp")"
   (cd sdk/android && ./gradlew -PflutterEngineVersion="$engine" \
     :mobileuse-core:assembleDebug :mobileuse-sdk:assembleDebug \
     :mobileuse-flutter:assembleDebug :mobileuse-protocol:jar)
   ```

4. 通过 `debugImplementation` 引入上述三个 AAR 和协议 JAR。直接使用本地文件时还需加入 AndroidX Startup 和 HiddenApiBypass 依赖，完整 Gradle 配置见 [demo 构建脚本](../../e2e/flutter/build.sh)。宿主提供 Flutter embedding，SDK 通过 ServiceLoader 发现 FlutterProvider。

## 查询

取得设备锁后运行 `muse tree`，读取 YAML 中的 `snapshotId` 和 `snapshotPath`。压缩树保留业务分组、独立动作和禁用控件。`+N folded` 表示已折叠的节点数。使用 `muse find --class InkWell` 搜索内部节点，将结果里的引用传给 `muse tree @ref --full`。三个视图共用相同的快照和编号。

再次执行无引用的 `muse tree` 会立即作废旧引用。采集超时返回 `TIMEOUT`，旧引用返回 `STALE_REF`。同一次采集允许不同框架之间存在帧差。未聚焦输入框的 `setText` 见 [#3](https://github.com/MimicHunterZ/MobileUse/issues/3)。

## 设备验收

验证环境为 Flutter 3.47.6、Android API 37 arm64、JDK 21、Node.js 24、pnpm 和 ImageMagick 7。确保 `adb`、`flutter`、`magick` 在 PATH 中。连接一台 arm64 设备，或通过 `MUSE_E2E_DEVICE` 指定设备序列号。

```sh
pnpm install --frozen-lockfile
(cd sdk/android && ./gradlew testDebugUnitTest :demo-app:assembleDebug)
bash e2e/flutter/build.sh
MUSE_E2E_FLUTTER=1 pnpm e2e:android
```

测试通过独立的 `MUSE_HOME` 启动真实守护进程，安装原生和 Flutter 两个 Debug 应用。Flutter 场景覆盖分组、表单、列表、弹窗、底部面板、浮层、透明遮挡、混排、双引擎、切页及超时恢复。截图测试分别测量原生控件和缩放色块的像素范围，允许误差为 2 px。
