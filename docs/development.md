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

## iOS 快照回放

在 macOS 的仓库根目录先构建 CLI 和守护进程，再运行[主机测试](../sdk/ios/Tests/SnapshotReplay/check.mjs)。它编译当前 Swift SDK 的测试入口，读取[版本清单](../sdk/ios/Tests/SnapshotReplay/samples.json)，无需启动模拟器。单独运行 `swift test` 不会执行此链路。

```sh
pnpm run build
node sdk/ios/Tests/SnapshotReplay/check.mjs
```

每份样本先检查 SDK 在点坐标下的结果，再通过真实 RPC、守护进程和 CLI 核对输出、像素坐标、引用和持久化快照。测试把设备发现限定在临时进程端口，使用独立目录，结束时释放锁、服务和文件。每个场景分别覆盖 iOS 18.5、26.0.1 和 26.5。采集工具链为本地 Xcode 27.3，26.0.1 是与 CI 相同的运行时版本。

| Demo | 每版观测 | 独立检查 |
|---|---|---|
| [gestures](../e2e/ios/gestures.ts) | 初始树 1 帧 | 完整 JSON、手势组合、动作、距离和滚动挂载。13 条真实触摸仍由设备核对 |
| [swiftui](../e2e/ios/swiftui.ts) | 完整树、YAML、四次搜索、子树共 7 帧 | 正文与标签、禁用继承、同名文本的不同引用、大小写和类名过滤、标识与按引用展开。保留系统的遍历顺序 |
| [layout](../e2e/ios/layout.ts) | 初始、滚动、旋转缩放共 3 帧 | 可见行、裁剪、重名文字、原生挂载、窗口命中和遮挡。[差异测试](../sdk/ios/Tests/SnapshotReplay/changes.mjs)用本轮全局快照调用当前文本与 JSON 比较逻辑。真实滚动和截图像素仍由[设备用例](../e2e/ios/layout.e2e.ts)验证 |

[输入规划](../sdk/ios/Tests/SnapshotReplay/input.mjs)从本轮布局快照解析目标，核对点击、拖动、滑动、双指轨迹和裁剪区外的错误。只计算屏幕像素坐标，设备的坐标量化、事件分发及回调另验。

**数据边界。** 单帧为 gzip 压缩的 JSON，多帧为 gzip 压缩的 JSON Lines，每行是一帧完整观测。多帧只接受同一会话中按序采集的记录。每次刷新用上一轮的注册表续接，分别读取刷新前与校验目标时的弱属性结果。样本中没有 SDK 节点、CLI 引用、手势优先级或差异结果。读取未录制的属性、资源表、命中位置或判活信息会使测试失败。闭包、指针、环境内部存储、未安全加载的属性和超过深度限制的子项保留缺口。

当前样本限定为已选定的单窗口竖屏 Demo。窗口选择、格式串和手势规则另有[手写单测](../sdk/ios/Tests/SnapshotReplay/Checks.swift)。回放不能证明私有接口仍可读取、对象实际存活或事件被正确接收。定向设备验证可用 `pnpm e2e ios --device "$UDID" --suite session --suite layout --suite pages` 和 `pnpm e2e ios --device "$UDID" --case gestures`，输入用例要求本机支持 Indigo。

**按需更新。** 先检查[录制条件](design/e2e-replay.md#录制入库与更新)。选择一个场景 `gestures`、`swiftui` 或 `layout`，再传已启动的临时模拟器 UDID。下面的命令会安装和启动 Demo，在布局场景向该 Demo 自身发送两次 `SIGUSR1`。

```sh
python3 sdk/ios/Tests/SnapshotReplay/capture.py layout "$UDID"
```

[探针](../sdk/ios/Tests/SnapshotReplay/Probe.swift)只注入临时构建副本，在解包前记录主值与附加属性，按实际读取收集平台事实。私有类型名中的地址替换为样本内一致的编号。[采集脚本](../sdk/ios/Tests/SnapshotReplay/capture.py)对压缩后读回的输入执行回放，与每次同源实时查询的完整响应逐字段比较，保留数组顺序。通过后只导出候选文件与清单到 `artifacts/snapshot-replay/<场景>/`。手动核对原始输入、Demo 声明和版本后再纳入对应文件，保留其他样本。清单的 `sha256` 覆盖解压后的全部字节，`base` 为采集时源码基线，`captureSourcesSHA256` 覆盖注入后的 SDK 与 Demo 源文件。

## Android 日志回放

在仓库根目录执行以下命令。LogActivity 没有接入 SDK。[回放测试](../packages/mobileuse-daemon/test/logcat-replay.test.ts)使用真实 CLI、守护进程、锁与 RPC，只替换设备发现和两次 adb 读取。它检查应用退出后的日志归属、时间窗口、级别和多行消息。[解码测试](../packages/mobileuse-daemon/src/logs/android.test.ts)再按每一个字节位置切分输入，核对流式读取、时间精度、损坏的头和不完整的末帧。

```sh
pnpm run build
pnpm exec vitest run packages/mobileuse-daemon/test/logcat-replay.test.ts packages/mobileuse-daemon/src/logs/android.test.ts
```

[采集清单](../packages/mobileuse-daemon/test/fixtures/logcat/samples.json)记录 API 24、26、37 的镜像指纹、adb 版本与实际命令。每个版本的一次查询包含两部分输入。

- `api-*.txt.gz` 是设备时间、进程、进程归属和已安装包查询的完整标准输出。API 24 的包名和 UID 分行，26 和 37 在同一行。由当前代码解析。
- `api-*.bin.gz` 从 `logcat -B -d` 保留 [LogActivity](../demos/android/src/logs/kotlin/io/github/mimichunterz/mobileuse/demo/LogActivity.kt) 启动时连续发出的三帧，含原始帧头。另有一份 API 37 [长标签截断](research/on-demand-logs.md)的单帧输入。`streamSHA256` 覆盖完整二进制流，`[start, end)` 为原始字节范围，`sha256` 和 `identitiesSHA256` 分别覆盖解压后的二进制和文本。其他应用的日志不入库。

**按需重采。** 使用空白临时模拟器，安装 `:demo-app:assembleLogs` 的产物，启动 LogActivity，读取 PID，强停应用并确认进程已退出。按[设备用例](../e2e/android/logs.e2e.ts)持锁执行 `logs --since 2m --app io.github.mimichunterz.mobileuse.demo.logs --pid "$PID" --tag Login --tag Auth --level info`。在 adb 标准输出交给 Daemon 之前旁路复制实际字节。用系统的 `logcat -v raw`、Demo 源码和包清单独立核对。逐帧确认三条消息相邻且完整，截取原字节，避免重新编码。审核内容后，对比同一次采集与压缩回读后的 CLI 输出，只纳入原始输入与来源。命令或采集范围改变时须重新核实数据。不要在个人设备上采集进程和包清单。

## iOS 日志回放

在 macOS 构建工作区后运行 `pnpm exec vitest run packages/mobileuse-daemon/test/oslog-replay.test.ts`。各主机都检查逐条到达的事件，Mac 额外经过真实的 `plutil`、Daemon 和 CLI。[原始样本清单](../packages/mobileuse-daemon/test/fixtures/oslog/samples.json)覆盖 iOS 18.5、26.0.1、26.5。

同一个无 SDK 的 [Console](../demos/ios/Sources/Host/Console.swift) 可执行文件分别用两个 Bundle ID 签名。启动并卸载第一个应用后，安装、启动并终止第二个。此时 `simctl listapps` 在两者中只列出后者，历史中的映像路径和 UUID 却相同。[回放](../packages/mobileuse-daemon/test/oslog-replay.test.ts)保留系统的原始 plist 和 NDJSON，分批送入当前[事件解析与归属判断](../packages/mobileuse-daemon/src/logs/ios-events.ts)。逐个查询时各收到自己的两条日志，合查时保留四条的顺序。详见 [ADR 0024](adr/0024-log-streaming.md)。

另用[手写时序测试](../packages/mobileuse-daemon/src/logs/ios.test.ts)覆盖 PID 复用、系统重启和迟到事件。连接重新初始化时清空归属并保留重置时间，阻止更早的身份事件恢复旧应用。当前时间窗尚未观测到身份或重置时，仍可向前查询。

重采时用 `simctl --set` 指向空的临时设备目录，避免记录个人路径。按[双应用用例](../e2e/ios/logs.e2e.ts)保存启动 PID，用 `dwarfdump --uuid` 独立核对映像。让系统按清单中的 `predicate` 导出这两个进程的 RunningBoard 连接事件和 Demo 日志。核对每一行事件在同次 CLI 查询的系统输出中均逐字节存在、顺序一致，保留系统原有的结束记录。清单的 `lines` 为完整流中从 1 开始的行号，`streamSHA256` 覆盖完整流，`sha256` 与 `appsSHA256` 覆盖解压后的 NDJSON 与 plist。只保留这两份输入，核对后的 CLI 输出不入库。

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
| 仅改 `logs/ios-events.ts` 或 iOS 日志样本 | 工作区事件测试和 Mac 上的 iOS 日志回放，无设备作业。日志回放与快照回放分开验收 |
| 仅改 `logs/android-logcat.ts`、`eval/comments.ts` 或 `eval/pending.ts` | 工作区包含 Android 日志回放和 Eval 取消时序单测。改动 adb 读取、启动、调试器或 VM 连接仍需设备 |
| 仅 `e2e/android/locate-apk.e2e.ts` | Linux 构建并核对 APK，修改构建夹具还会跑设备 XML 定位 |
| 仅改 Android 的 `ViewSemantics.kt` 或 `ComposeSemantics.kt` | JVM 单测和 Android 构建，无设备作业。View 规则还会编译 Flutter Android 桥接 |
| Android 平台读取或 Compose 布局采集 | JVM、Android 构建和模拟器。instrumentation 核对完整目录初态、无障碍属性与布局句柄，CLI 对混排和弹窗做交互验收 |
| 仅改 Flutter 的 `control_semantics.dart` | 三个[指定版本](../scripts/ci-changes.ts)均跑 Dart 分析和 Widget Test。引擎和挂载改动保留设备检查 |
| iOS SDK 测试 | SwiftPM 测试。修改快照样本时还要在 Mac 上执行全部九份回放 |
| 仅改 [SwiftUI 手势规则](../sdk/ios/Sources/MobileUseUIKit/SwiftUIGestureRules.swift)、[文本格式化](../sdk/ios/Sources/MobileUseUIKit/SwiftUITextFormat.swift)或[窗口筛选](../sdk/ios/Sources/MobileUseUIKit/WindowSelection.swift) | SwiftPM、桥接编译和三个版本的主机回放，无设备作业 |
| 仅改 Daemon 的 [find](../packages/mobileuse-daemon/src/snapshot/find.ts)、[文本差异](../packages/mobileuse-daemon/src/tree/tree-diff.ts)或 [JSON 差异](../packages/mobileuse-daemon/src/snapshot/changes.ts) | 工作区单测和 Mac 快照回放，无设备作业。改动 `snapshot-store.ts` 等会话或发布逻辑仍需设备 |
| 仅改 Daemon 的 `input-gesture.ts`、`tap-point.ts`、`swipe.ts` 或 `tracks.ts` | 工作区单测和 Mac 快照回放。真实目标解析、轨迹执行进度和输入后端改动保留设备检查 |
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
