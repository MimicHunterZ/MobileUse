# 本地开发与示例验证

本页供 MobileUse 维护者从仓库源码构建、测试和验证工具。

查询应用界面和按引用操作需要接入 SDK。未指定应用时，按全屏像素坐标操作或发送按键只需连接设备。iOS 输入取决于[模拟器的 HID 支持](architecture/ui-input.md#4-设备后端与框架扩展)。

## 从源码运行

在仓库根目录使用 Node.js 24+ 和 [仓库指定的 pnpm](../package.json)。构建包含 Android 拖动辅助程序，需要 JDK 17+、Android SDK Platform 和 Build Tools，非默认安装路径设置 `ANDROID_HOME`。macOS 构建还需要 Xcode 和 iOS Simulator SDK。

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

## CI 检查范围

日常改动通过 PR 合入 `main`。[CI](../.github/workflows/ci.yml) 比较两个分支的共同祖先与 PR 最新提交。同一 PR 推送新提交时，取消上一轮检查。合入前需与最新 `main` 同步并通过 `CI result`。该检查汇总所有作业的结果。按范围跳过的平台不影响合入，任何作业失败或取消都会阻止合入。

[选择脚本](../scripts/ci-changes.ts)合并所有路径的影响范围，移动文件时同时考虑新旧路径。只改普通文档时，`Select checks` 在 Ubuntu 校验版本、链接和索引。其他 PR 都运行 `pnpm run check`，再执行命中的主机、产物和设备任务。用下列命令在本地预览矩阵和待验项。

```sh
node scripts/ci-changes.ts --dry-run e2e/ios/logs.e2e.ts e2e/input.ts
node scripts/ci-changes.ts --dry-run packages/mobileuse-daemon/src/eval/swift-parser.ts
node scripts/ci-changes.ts --dry-run packages/mobileuse-daemon/src/eval/lldb-dap.ts
```

排查 Mac 耗时先看 `CI result` 的[时间表](../scripts/ci-timing.ts)。从本轮启动到作业创建且依赖完成为前置等待，之后到作业开始为排队和调度，再到作业结束为执行。表格按完成时间从晚到早排序，重跑只计本轮实际执行的任务。并行任务的执行时长相加得到 Mac 占用时间。判断 PR 等了多久要看整个工作流的起止时间。统计使用只读的 Actions 元数据，读取失败不影响测试判定。

iOS 矩阵按 CoreSimulator 的主版本和次版本选择唯一设备。实际镜像可能包含补丁版本，例如 `iOS-26-0` 对应 `26.0.1`。每批验收记录设备报告的完整版本，同一任务中必须保持一致。

Swift 桥接编译和 [Eval 片段编译](../packages/mobileuse-daemon/src/eval/check-snippets.ts)优先复用已选中的 Flutter iOS 作业。没有该作业时，前者在 Swift SDK 作业执行，后者在 `mac-host` 执行。SwiftPM 测试和协议边界检查仍在 Swift SDK 作业执行。汇总核对每项编译恰好在计划的作业成功一次。

| 改动示例 | 工作区检查之外的验证 |
|---|---|
| CLI 帮助、树文本格式或普通 TypeScript 单测 | 无需模拟器。Darwin 专有用例在 Mac 上运行 |
| 仅改查找、树差异或手势轨迹计算 | 主机运行查询、快照和输入测试。输入命令和轨迹规则保留 CLI 打包检查。改到实际采集、坐标分发或回调时仍运行对应平台 |
| 双击进度或多指轨迹执行 | 涉及 iOS 时保留两版系统的安装包验收。双击在 Android 输入、iOS 手势页、Flutter 的输入、定位和脚本中验证。多指轨迹按平台验证实际移动、中断恢复和缩放。修改公共输入后端时恢复对应平台的完整输入范围 |
| 仅改 Swift 或 Dart 片段解析 | 主机测试与对应编译器检查。改到包装或运行时则验证对应设备入口 |
| LLDB 通道 | 运行原生 iOS Eval，另在 Flutter iOS 验证原生混排求值和原生日志。共用会话代码变更会选回完整 Flutter Eval |
| 仅改 SwiftUI 手势规则、文本格式或 Swift JSON 写入 | SwiftPM 测试、协议检查和桥接编译。实际 SwiftUI 读取仍在两版系统验证 |
| 仅改 Flutter 包的 Dart 测试 | 运行三个版本的 Flutter 检查，跳过无关的 AAR 和宿主 APK 构建 |
| CLI Skill 源文、生成物 | 在 Mac 上打包并离线安装，校验入口和二进制 |
| 仅改 CLI Code Mode 实现 | 跑脚本、日志和输入链路，Eval 只跑各宿主的 `mobileuse run` 用例。同时修改 Eval 实现或测试时，完整运行受影响的 Eval 套件 |
| 仅 `e2e/ios/logs.e2e.ts` | iOS 26.0 的 logs，全文件收集 |
| `packages/mobileuse-daemon/src/logs/ios.ts` | Darwin 主机、原生 iOS 与 Flutter iOS 日志 |
| 仅 `e2e/android/locate-apk.e2e.ts` | Linux 构建并核对 APK，修改构建夹具还会跑设备 XML 定位 |
| Flutter Android 桥接模块 | SDK 打包、协议可见性、三版 Flutter 宿主对照、Demo 和 Git 宿主的 APK 隔离。真机或 ARM64 模拟器验收单列 |
| Android Compose 采集 | JVM、Android 构建和模拟器。instrumentation 核对完整目录初态，CLI 对混排和弹窗做交互验收 |
| iOS SDK 测试 | SwiftPM 测试。修改 SDK 源码时增加桥接编译和对应设备套件 |

[路径规则](../scripts/ci-e2e.ts)决定受影响的套件，[设备矩阵](../scripts/ci-matrix.ts)决定宿主与系统版本。直接修改整套测试优先于场景抽样。新增套件时登记[平台和设备要求](../e2e/suites.ts)。移动或删除套件时，在路径规则的 `consumers` 中将旧路径指向接手的套件。确需撤销覆盖时显式登记空列表并写明原因。

原生 Android 使用临时 API 35 x86_64 模拟器。[包含 Kotlin Eval 的原生批次](../scripts/ci-device.ts)在 CI 的 JDK 21 上用 `-XX:TieredStopAtLevel=1` 减少短进程的即时编译开销。各片段仍独立运行 Kotlin 编译器和 D8。开机后与作业结束时记录 ADB 连接编号、系统运行时长和 `adbd` 进程，便于排查断连。

Mac 上并行构建工作区并查找模拟器。守护进程启动时会等待 ADB 首批设备，工作区准备阶段先启动可用的 ADB 服务。原生 iOS 作业在开机前编译[所选套件](../scripts/ci-matrix.ts)需要的 Debug 宿主，同时用独立的 `locks` 查询预热 Node 编译缓存并退出守护进程。测试仍自行启动守护进程和取锁。日志和启动套件使用各自的构建流程。编译结果在作业内跨批次复用，回执的 `buildTimings` 仅记录实际构建。安装和启动仍按批次进行。

首次枚举通过 Xcode 完成初始化。[准备脚本](../scripts/ci-ios.sh)确认启动脚本指向同一份 Apple `simctl` 后，本作业通过 `PATH` 查找的 `xcrun simctl` 直接运行该工具，避免每次调用都执行 `xcodebuild -runFirstLaunch`。

Flutter iOS 在开机前构建宿主并编译分配给该作业的片段。各批次复用本次构建，仍需安装、启动和核对应用回调。需要 LLDB 时提前查找调试器并运行 `--help`。同一作业内复用路径和符号索引，每次原生求值仍独立附加和断开。

只有安装包验收等待正式 tarball。iOS 26.0 前两次启动若连续 60 秒停在 BackBoard，回收该次启动。其余情况保留 150 秒上限，最多启动 3 次。已进入用例后不会自动重发操作。

每个任务按[验收计划](../e2e/README.md#定向执行)运行，`CI result` 核对必跑作业、Flutter 工具链版本、实际用例和提交。Flutter Android 的 ARM64、双 iPhone 与跨端隔离在摘要中单列待验项和命令。

协议生成器的实现和模板由 `pnpm run codegen:check` 逐字比较全部生成文件。生成结果发生变化时，按变更的 SDK 选择验证。生成入口、目标清单、共享协议、`VERSION`、工作流、选择器实现、未识别路径、空改动或无法可靠比较时执行 `Full CI`。

`Full CI` 保留所有主机检查、原生和 Flutter Android APK、原生 Android 模拟器、iOS 18.5 与 26.0 的定位、身份、安装包、输入及重连，以及 iOS 26.0 差异链、会话和 Flutter iOS 冒烟。明确命中的其他套件仍会执行。完整设备回归见[验收入口](../e2e/README.md)，正式候选包另做[分发验收](../e2e/distribution/README.md)。

普通 PR 合入后不再触发 CI。`main` 上修改 `VERSION` 时，自动对[待发布提交](release.md#等待-ci-并正式发布)执行全量检查。需要手动跑全量时，在 Actions 选择 **CI → Run workflow**，或执行 `gh workflow run ci.yml --ref main`。这不会发布软件包。

新增检查作业时，将其加入 `result.needs`，并按依赖更新[分流用例](../scripts/ci-changes.test.ts)。分支保护依赖固定的检查名称 `CI result`。

## 读取界面并点击一次

在同一终端将 `MOBILEUSE_DEVICE` 设为 `devices` 返回的设备 `id`。已有 Debug 应用时，启动应用并保持前台。也可以按[设备验收](../e2e/README.md)安装 Demo。退出已运行的 Demo，再选择下方对应平台的命令启动示例。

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

`sent` 表示设备后端已发送输入。核对 `diff` 中的新增、移除和修改，确认应用效果。`find` 保留上次全局 `tree` 的比较基线。若回执显示 `ui: unavailable`，先重新读取界面，避免重复点击。脚本需要[完整回执](../.agents/skills/mobileuse/SKILL.md#判断输入结果)时，在上面的点击命令中加上 `--format json`。

## SDK 本地开发接入

以下只用于开发或验证本仓库 SDK，不是普通宿主接入已发布版本所需的步骤。

- Android：在宿主 `settings.gradle.kts` 顶层使用 `includeBuild("/path/to/MobileUse/sdk/android")` 替代 Maven 坐标；仓库 Android Demo 与 SDK 同属一个构建，直接使用 `project(...)`。
- XML Locate Gradle 插件：在 `pluginManagement` 中使用 `includeBuild("/path/to/MobileUse/sdk/android/xml-locate-plugin")`，此时省略插件版本。
- iOS CocoaPods：以相对 Podfile 的 `:path => '../MobileUse'` 替换 Git 地址与标签。
- Flutter 的仓库 Demo 使用本地 Pub `path`，CLI 和插件来自同一提交。外部项目使用[已发布标签](../sdk/flutter/README.md#应用接入)。

### Flutter Android 本地 Maven 产物

运行 `bash demos/flutter/build.sh` 或 [Flutter Android E2E](../e2e/README.md) 时，[脚本](../scripts/flutter-android-repo.sh)用 `stageSdk` 在生成的宿主内准备独立 Maven 仓库。它通过 `exclusiveContent` 限定 MobileUse 的来源，核对 App 解析的五个运行时文件并打印 SHA-256。仅改 Pub 的 `path` 无法选择原生产物。CI 在 `flutter-aar` 作业构建一次，三个 Flutter 版本共用相同文件。[分发验收](../e2e/distribution/README.md#选择候选包)直接传入候选清单的原文件。

在仓库根目录可分别检查最低引擎下的桥接单测、协议可见性和指定 Flutter SDK 的真实消费。切换 Flutter 版本时同步更新 `PATH` 和已设置的 `FLUTTER_ROOT`。

```bash
bash scripts/check-flutter-bridge.sh android
# Flutter 3.47.6 的模板默认版本及 KGP 2.5.0 压力组
bash scripts/check-flutter-bridge.sh android-host-current
# 在包含本次变更的干净提交验证 Git 插件、缺包、错版及各构建模式
node e2e/flutter/git-release.ts "file://$PWD" "$(git rev-parse HEAD)" android
```

Flutter 3.35.0 用 `android-host`，3.50.3 用 `android-host-builtin`。若需跨版本复用一次构建，可先运行 `sdk/android/gradlew -p sdk/android stageSdk`，在相应命令前设置 `MOBILEUSE_ANDROID_REPO="$PWD/sdk/android/build/central"`。指定后不会重新打包或从其他仓库补齐。设备压力组见[复验方法](research/flutter-android-aar.md#复验方法)。

## 维护命令手册

修改 [CLI 命令定义](../packages/cli/src/definitions/)和[操作指导](../packages/cli/skill/)后运行 `pnpm run skills:generate`，核对并一并提交[分发目录](../.agents/skills/mobileuse/)的变化。`pnpm run skills:check` 只读检查文件集合、内容、索引和包内链接。安装依赖后即可运行这两条命令。`codegen` 和 `codegen:check` 在处理协议后分别执行对应步骤，CI 通过 `pnpm run check` 在构建前检查。

每条命令对应一份 `references/<命令路径>.md` 源文，路径中的空格换为连字符。改名或删除命令时，同步调整源文与文档链接。生成器用页尾的校验和核对相对路径和正文，只自动移除内容完整的旧生成页。遇到人工改动或来源不明的文件，先保留到分发目录外，将需要的内容合入源文后重新生成。
