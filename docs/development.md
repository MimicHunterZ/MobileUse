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

## SwiftUI 手势回放

在 macOS 的仓库根目录执行以下命令。第一步构建当前工作树的 CLI 与守护进程。第二步编译 Swift 回放程序并检查 [`gestures` 样本清单](../sdk/ios/Tests/GestureReplay/samples.json)，无需启动模拟器。

```sh
pnpm run build
node sdk/ios/Tests/GestureReplay/check.mjs
```

每个版本单独启动进程。先用当前 SDK 在点坐标下检查节点，再用真实 CLI 的 `tree --full --format json` 检查像素坐标、引用和父子顺序。两个入口与设备目录复用[手势断言](../e2e/ios/gestures.ts)。[测试](../sdk/ios/Tests/GestureReplay/check.mjs)将设备发现限定在回放进程的临时端口，校验应用、锁与唯一一次查询。测试进程在退出时清理临时目录。

当前录制来自本地 Xcode 27.3 下的 iOS 18.5、26.0.1 和 26.5。每个版本都在同一次查询上通过实时与回放比对。26.0.1 与 CI 的模拟器运行时版本相同，CI 的 Xcode 工具链另行验证。只要选中回放，`CI result` 就会核对 `mac-host` 中回放步骤的成功状态，设备作业不能替代它。

**采样范围**限于单窗口竖屏 Demo 的初始状态。保留完整 SwiftUI 调试图、主值反射字段、附加属性、视图层级、图层、滚动容器、显示尺度与身份关系。[读取接口](../sdk/ios/Tests/GestureReplay/Runtime.swift)用样本内的对象编号恢复共享引用。闭包、指针、环境内部存储、未安全加载的属性及超出反射上限的子项标明缺口。读取缺口会使测试失败。这个适配器只支持该场景的原生宿主，无法证明 UIKit 命中、私有 API、弱引用判活或触摸回调。设备入口仍为 `pnpm e2e ios --device "$UDID" --case gestures`。

**更新时**只用已启动的临时模拟器。以下命令会安装 Demo 并启动 `gestures`，可一次传多个 UDID。只在[更新条件](design/e2e-replay.md#录制入库与更新)满足时运行。

```sh
python3 sdk/ios/Tests/GestureReplay/capture.py "$UDID"
```

[探针](../sdk/ios/Tests/GestureReplay/Probe.swift)在临时构建副本中用 `ObservedGraph` 包装[实时读取器](architecture/ui-snapshot.md#swiftui)。它在筛选前记录元素和属性名，在原值加载后、解包前记录主值与附加值。Swift 私有类型中的地址按样本局部编号替换。脚本把压缩后再读回的输入交给主机 SDK，与同次实时查询的完整响应逐字段比较，保留数组顺序。通过后只导出候选压缩包与清单到 `artifacts/gesture-replay/`，不会刷新入库样本或预期。人工核对原始输入、Demo 声明和版本后再替换对应文件，保留其他版本。清单的 `sha256` 覆盖解压后的 JSON 字节，`base` 是源码基线，`captureSourcesSHA256` 覆盖注入探针后的 SDK 与 Demo 源文件，计算方式见[采集脚本](../sdk/ios/Tests/GestureReplay/capture.py)。

## CI 检查范围

下文说明现行 CI。逐模块减少模拟器启动的目标、迁移条件与发布前验收见[框架原始样本与 E2E 回放设计](design/e2e-replay.md)。

日常改动通过 PR 合入 `main`。[CI](../.github/workflows/ci.yml) 比较两个分支的共同祖先与 PR 最新提交。同一 PR 推送新提交时，取消上一轮检查。合入前需与最新 `main` 同步并通过 `CI result`。该检查汇总所有作业的结果。按范围跳过的平台不影响合入，任何作业失败或取消都会阻止合入。

[选择脚本](../scripts/ci-changes.ts)合并所有路径的影响范围，移动文件时同时考虑新旧路径。只改普通文档时，`Select checks` 在 Ubuntu 校验版本、链接和索引。其他 PR 都运行 `pnpm run check`，再执行命中的主机、产物和设备任务。用下列命令在本地预览矩阵和待验项。

```sh
node scripts/ci-changes.ts --dry-run e2e/ios/logs.e2e.ts e2e/input.ts
```

排查 Mac 耗时先看 `CI result` 的[时间表](../scripts/ci-timing.ts)。从本轮启动到作业创建且依赖完成为前置等待，之后到作业开始为排队和调度，再到作业结束为执行。表格按完成时间从晚到早排序，重跑只计本轮实际执行的任务。并行任务的执行时长相加得到 Mac 占用时间。判断 PR 等了多久要看整个工作流的起止时间。统计使用只读的 Actions 元数据，读取失败不影响测试判定。

iOS 矩阵按 CoreSimulator 的主版本和次版本选择唯一设备。实际镜像可能包含补丁版本，例如 `iOS-26-0` 对应 `26.0.1`。每批验收记录设备报告的完整版本，同一任务中必须保持一致。

需要编译 Swift 与 Flutter 桥接代码时，优先复用 Flutter iOS 作业已安装的工具链，在开机前编译。未选中 Flutter iOS 时由 Swift SDK 作业编译。SwiftPM 测试和协议边界检查仍在 Swift SDK 作业上运行。汇总会校验桥接编译的执行位置和成功状态。

| 改动示例 | 工作区检查之外的验证 |
|---|---|
| CLI 帮助、树文本格式或普通 TypeScript 单测 | 无需模拟器。Darwin 专有用例在 Mac 上运行 |
| CLI Skill 源文、生成物 | 在 Mac 上打包并离线安装，校验入口和二进制 |
| 仅改 CLI Code Mode 实现 | 跑脚本、日志和输入链路，Eval 只跑各宿主的 `mobileuse run` 用例。同时修改 Eval 实现或测试时，完整运行受影响的 Eval 套件 |
| 仅 `e2e/ios/logs.e2e.ts` | iOS 26.0 的 logs，全文件收集 |
| `packages/mobileuse-daemon/src/logs/ios.ts` | Darwin 主机、原生 iOS 与 Flutter iOS 日志 |
| 仅 `e2e/android/locate-apk.e2e.ts` | Linux 构建并核对 APK，修改构建夹具还会跑设备 XML 定位 |
| Android Compose 采集 | JVM、Android 构建和模拟器。instrumentation 核对完整目录初态，CLI 对混排和弹窗做交互验收 |
| iOS SDK 测试 | SwiftPM 测试。修改手势样本时还要在 Mac 上执行完整回放 |
| 仅改 [SwiftUI 手势优先级与动作规则](../sdk/ios/Sources/MobileUseUIKit/SwiftUIGestureRules.swift) | SwiftPM、桥接编译和三个版本的主机回放，无设备作业 |
| SwiftUI 反射、属性读取、原生类型转换与挂载 | 主机检查、回放和原有设备套件。混合改动取并集 |

[路径规则](../scripts/ci-e2e.ts)决定受影响的套件，[设备矩阵](../scripts/ci-matrix.ts)决定宿主与系统版本。直接修改整套测试优先于场景抽样。新增套件时登记[平台和设备要求](../e2e/suites.ts)。移动或删除套件时，在路径规则的 `consumers` 中将旧路径指向接手的套件。确需撤销覆盖时显式登记空列表并写明原因。

原生 Android 使用临时 API 35 x86_64 模拟器。Mac 上并行构建工作区并查找模拟器，构建完成后再开机，避免编译原生工具与系统启动争用资源。只有安装包验收等待正式 tarball。iOS 26.0 前两次启动若连续 60 秒停在 BackBoard，回收该次启动。其余情况保留 150 秒上限，最多启动 3 次。已进入用例后不会自动重发操作。

每个任务按[验收计划](../e2e/README.md#定向执行)运行，`CI result` 核对必跑作业、Flutter 工具链版本、实际用例和提交。Flutter Android 的 ARM64、双 iPhone 与跨端隔离在摘要中单列待验项和命令。

共享协议、`VERSION`、工作流、选择器、未识别路径、空改动或无法可靠比较时执行 `Full CI`。它保留所有主机检查、Android APK、原生 Android 模拟器、iOS 18.5 与 26.0 的定位、身份、安装包、输入及重连，以及 iOS 26.0 差异链、会话和 Flutter iOS 冒烟。明确命中的其他套件仍会执行。完整设备回归见[验收入口](../e2e/README.md)，正式候选包另做[分发验收](../e2e/distribution/README.md)。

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
- Flutter：`flutter pub add --dev mobileuse_flutter --path=/path/to/MobileUse/sdk/flutter/mobileuse_flutter`。

## 维护命令手册

修改 [CLI 命令定义](../packages/cli/src/definitions/)和[操作指导](../packages/cli/skill/)后运行 `pnpm run skills:generate`，核对并一并提交[分发目录](../.agents/skills/mobileuse/)的变化。`pnpm run skills:check` 只读检查文件集合、内容、索引和包内链接。安装依赖后即可运行这两条命令。`codegen` 和 `codegen:check` 在处理协议后分别执行对应步骤，CI 通过 `pnpm run check` 在构建前检查。

每条命令对应一份 `references/<命令路径>.md` 源文，路径中的空格换为连字符。改名或删除命令时，同步调整源文与文档链接。生成器用页尾的校验和核对相对路径和正文，只自动移除内容完整的旧生成页。遇到人工改动或来源不明的文件，先保留到分发目录外，将需要的内容合入源文后重新生成。
