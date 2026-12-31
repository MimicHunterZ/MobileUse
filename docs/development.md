# 本地开发与示例验证

本页供 MobileUse 维护者从仓库源码构建、测试和验证工具。

查询应用界面、按引用操作和编辑当前输入框需要接入 SDK。未指定应用时，按全屏像素坐标操作或发送物理按键只需连接设备。iOS 触摸与物理按键取决于[模拟器的 HID 支持](architecture/ui-input.md#4-设备后端与框架扩展)。

## 从源码运行

在仓库根目录使用 [package.json](../package.json) 指定的 Node.js 和 pnpm。构建包含 Android 触摸辅助程序 `mobileuse-touch.jar`，需要 JDK 17+、Android SDK Platform 和 Build Tools，非默认安装路径设置 `ANDROID_HOME`。macOS 构建还需要 Xcode 和 iOS Simulator SDK。

Linux 从源码构建时，[日志管道检测模块](../packages/cli/native/build-log-pipe.sh)需要 C 编译器（默认 `cc`，可用 `CC` 指定）和 Node.js 头文件。默认查找 Node.js 安装目录下的 `include/node`，其他位置用 `NODE_INCLUDE_DIR` 指向包含 `node_api.h` 的目录。npm 包已包含 Linux x64、arm64、ppc64le 和 s390x 模块，其他架构可在目标主机从源码构建。

以下示例使用 Bash 或 Zsh 和 `jq`。

```sh
pnpm install --frozen-lockfile
pnpm run build
mobileuse() { node packages/cli/dist/bin.mjs "$@"; }
mobileuse --version
mobileuse devices
```

`mobileuse` 会按需启动守护进程。Android 设备需能通过 `adb` 访问，iOS 模拟器需已启动。升级已有工作区时先看[版本与连接](../.agents/skills/mobileuse/SKILL.md#版本与连接)。

首次使用 Kotlin 求值时另执行 `mobileuse setup android`。在本地用 `python3 -B sdk/android/check-maven.py` 构建并检查[发布模块](../sdk/android/central/bundle.py)和测试宿主（需 JDK 21、GnuPG）。默认只检查依赖和 APK，指定 `ANDROID_SERIAL` 可在专用模拟器检查实际启动与连接。打包 CLI 后用 `node scripts/npm-android.ts` 验证安装和修复。

### 模拟器触摸验收

在 macOS 运行 `bash scripts/test-indigo.sh`、`pnpm --filter @mimichunterz/mobileuse run pack:local` 和 `node scripts/npm-check.ts`，核对随包分发的主机程序与模拟器内的方向、触屏计数程序。使用安装后的 CLI 指定测试模拟器 UDID，记录 `xcodebuild -version`、CoreSimulator 的 `CFBundleVersion`、模拟器运行时与回执 `via`。新旧后端选择与释放规则见[设备后端](architecture/ui-input.md#4-设备后端与框架扩展)。

用启用窗口触摸记录的测试应用核对首次点击、连续输入与中断后的独立点击。对 SwiftUI 开关连续执行默认 `tap`，每次应只改变一次值。参照[自定义手势](../.agents/skills/mobileuse/references/gesture.md#取消触摸)对同一路径分别执行正常结束与取消。DTUHID 应收到对应的抬起或取消，取消后立即点击仍能命中。Indigo 应在首次按下前拒绝计划取消。对照应用回调的原因与复验条件见[点击时长](research/ui-input.md#ios-点击时长选择)。

## CI 检查范围

PR 合入前与最新 `main` 同步并通过 [CI result](../.github/workflows/ci.yml)。修改[分流规则](../scripts/ci-changes.ts)时，用实际改动的单项和组合路径预览，再跑[分流用例](../scripts/ci-changes.test.ts)。例如检查 iOS 核心模块是否同时触发 Flutter 桥接验证。

```sh
node scripts/ci-changes.ts --dry-run sdk/ios/Sources/MobileUseCore/NodeRegistry.swift
```

比较耗时时固定工作负载，记录提交号、运行 ID、重试轮次和缓存条件。用 [Mac 作业时间表](../scripts/ci-timing.ts)区分依赖等待、排队与执行。单个作业缩短后，仍要核对整轮 CI 的关键路径。

`main` 上更新 `VERSION` 时自动触发全量检查。其他提交可用 `gh workflow run ci.yml --ref main` 手动运行。正式发布前核对[待打标签的提交](release.md#等待-ci-并正式发布)。

## 读取界面并点击一次

在同一终端将 `MOBILEUSE_DEVICE` 设为 `devices` 返回的设备 `id`。已有 Debug 应用时，启动应用并保持前台。如果设备中已安装仓库的示例应用，可先退出示例，再用下方命令启动指定页面。

```sh
export MOBILEUSE_DEVICE='<设备 id>'
```

- Android 计数器使用 `state-counter-increment`，点击后当前值加一。
  ```sh
  adb -s "$MOBILEUSE_DEVICE" shell am start -W -n io.github.mimichunterz.mobileuse.demo/.debug.CaseCatalogActivity --es scene state/counter
  ```
- iOS 模拟器的重叠按钮场景使用 `overlay-over`，点击后“等待操作”变为“上层按钮”。
  ```sh
  xcrun simctl launch "$MOBILEUSE_DEVICE" io.github.mimichunterz.mobileuse.demo -scenario overlay
  ```

等界面出现后执行 `mobileuse apps`，用 `data.apps` 中前台进程的 `target` 设置 `MOBILEUSE_APP`。将 `button_id` 换成页面上的标识。以下命令只在唯一匹配时点击，子 Shell 退出时释放设备锁。

```sh
export MOBILEUSE_APP='<应用 target>'
button_id='overlay-over'
(
  set -e
  MOBILEUSE_LOCK=$(mobileuse lock | jq -er '.data.lockId')
  export MOBILEUSE_LOCK
  trap 'mobileuse unlock' EXIT
  mobileuse tree
  ref=$(mobileuse find --id "$button_id" | jq -er '.data.matches | select(length == 1) | .[0].ref')
  mobileuse tap "$ref"
)
```

iOS 示例的一次实际输出如下，省略快照路径和其他节点。引用编号以当次查询为准。

```text
tap @822 sent
snapshotId: snap_15
diff:
  ~ Text @924 "上层按钮"
  ~ AccessibilityNode @930 label="上层按钮" value="开始、上层按钮"
```

点击回执中的 `sent` 表示设备后端已发送输入。核对 `diff` 中的新增、移除和修改，确认应用效果。`find` 保留上次全局 `tree` 的比较基线。若回执显示 `ui: unavailable`，先重新读取界面，避免重复点击。脚本需要[完整回执](../.agents/skills/mobileuse/SKILL.md#判断输入结果)时，在上面的点击命令中加上 `--format json`。

## SDK 本地开发接入

开发或验证本仓库 SDK 时，让宿主使用当前工作区的产物。

- Android：在宿主 `settings.gradle.kts` 顶层使用 `includeBuild("/path/to/MobileUse/sdk/android")` 替代 Maven 坐标；仓库 Android Demo 与 SDK 同属一个构建，直接使用 `project(...)`。
- XML Locate Gradle 插件：在 `pluginManagement` 中使用 `includeBuild("/path/to/MobileUse/sdk/android/xml-locate-plugin")`，此时省略插件版本。
- iOS CocoaPods：以相对 Podfile 的 `:path => '../MobileUse'` 替换 Git 地址与标签。
- Flutter 的仓库 Demo 使用本地 Pub `path`，CLI 和插件来自同一提交。外部项目使用[已发布标签](../sdk/flutter/README.md#应用接入)。

iOS 语言服务默认可能按 macOS 检查。按 [Package.swift](../Package.swift) 的最低部署版本预构建 SwiftPM 依赖，并将同一 iOS 模拟器编译目标传给诊断工具。无需启动对应版本的模拟器。

### Flutter Android 本地 Maven 产物

运行 `bash demos/flutter/build.sh` 时，[脚本](../scripts/flutter-android-repo.sh)用 `stageSdk` 在生成的宿主内准备独立 Maven 仓库。它通过 `exclusiveContent` 限定 MobileUse 的来源，核对 App 解析的五个运行时文件并打印 SHA-256。仅改 Pub 的 `path` 无法选择原生产物。

在仓库根目录可分别检查最低引擎下的桥接单测、协议可见性和指定 Flutter SDK 的真实消费。切换 Flutter 版本时同步更新 `PATH` 和已设置的 `FLUTTER_ROOT`。

```bash
bash scripts/check-flutter-bridge.sh android
# Flutter 3.47.6 的模板默认版本及 KGP 2.5.0 压力组
bash scripts/check-flutter-bridge.sh android-host-current
```

Flutter 3.35.0 用 `android-host`，3.50.3 用 `android-host-builtin`。若需跨版本复用一次构建，可先运行 `sdk/android/gradlew -p sdk/android stageSdk`，在相应命令前设置 `MOBILEUSE_ANDROID_REPO="$PWD/sdk/android/build/central"`。指定后不会重新打包或从其他仓库补齐。工具链压力组见[复验方法](research/flutter-android-aar.md#复验方法)。

## 维护命令手册

按[手册维护流程](../.agents/skills/mobileuse-docs/SKILL.md#同步命令手册)更新。只读核对生成结果用 `pnpm run skills:check`。
