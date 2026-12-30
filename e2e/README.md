# 设备验收

验证发布包在五种宿主中的安装、运行和 Release 隔离，见[发布包验收](distribution/README.md)。日常示例回归按下文执行。

在仓库根目录使用 Node 24 和仓库指定的 pnpm，先执行 `pnpm install --frozen-lockfile`。用 `adb devices` 或 `xcrun simctl list devices booted` 查看设备。目标平台只有一台在线设备时可省略 `--device`。

| 目标 | 环境 | 日常回归 |
|---|---|---|
| Android | JDK 21、Android SDK 35、API 24+ | `pnpm e2e android --device "$SERIAL"` |
| iOS | Apple Silicon、Xcode、已启动的 iPhone 模拟器、ImageMagick 7 | `pnpm e2e ios --device "$UDID"` |
| Flutter | 对应原生工具链、[Flutter SDK](../sdk/flutter/README.md#应用接入)、ImageMagick 7，Android 需 arm64 | `pnpm e2e flutter --platform android --device "$SERIAL"` 或 `pnpm e2e flutter --platform ios --device "$UDID"` |

首次执行构建 CLI 和所选示例，安装到指定设备。每轮使用隔离的守护进程目录，串行运行套件。Android 验收只发现指定设备上的测试应用，转发的创建与回收使用真实 adb。`forwards` 套件验证多个守护进程之间的隔离、异常退出后的回收及转发改绑。两个进程同时构建会相互覆盖 CLI，多个守护进程扫描 iOS 模拟器也会争用 SDK 连接，因此同一工作区的验收入口按顺序运行。请使用空闲测试设备。

## 定向执行

[套件清单](suites.ts)同时供本地入口和 CI 分流使用。重复传入 `--suite` 可在同一轮运行多个套件。显式选择的每个文件都必须有测试命中。`--dry-run` 只输出所选套件和设备要求，不安装、不连接设备。

```sh
pnpm e2e ios --suite logs --suite locate --dry-run
pnpm e2e flutter --platform android --full --dry-run

pnpm e2e android --case state/counter
pnpm e2e android --suite touch --test 'Compose tap'
pnpm e2e android --suite forwards
pnpm e2e android --suite eval
pnpm e2e ios --case gestures
pnpm e2e ios --suite eval
pnpm e2e ios --suite swiftui-tap
pnpm e2e flutter --platform ios --suite input
pnpm e2e flutter --platform android --case groups
```

CI 使用 `--plan FILE` 传递一个宿主的一组测试。例如把下列 JSON 保存为 `/tmp/ios.json`，执行 `pnpm e2e ios --device "$UDID" --plan /tmp/ios.json`。只选部分测试时，`only` 填同一文件内的完整用例名数组。去掉 `only` 就运行套件中所有适用的用例。

```json
{"app":"ios","platform":"ios","suites":["swiftui-tap"],"only":["compact input diff and JSON share the last observed baseline"]}
```

执行器在同一宿主环境中收集真实注册项，逐个比较 `expected.json` 与 `results.json` 的文件名、完整用例名和通过状态。CI 摘要和 `coverage.json` 单列每套的通过、失败、跳过、缺失与重复数量。宿主、设备、运行系统或执行集合不匹配时，CI 拒绝这份结果。失败作业保留已生成的清单、计数和阶段耗时 7 天。

调整[日常检查范围](../docs/development.md#ci-检查范围)时，对照原用例的输入、预期和独立观测。主机用例直接调用生产代码。例如 [SwiftUI 规则](../sdk/ios/Tests/MobileUseUIKitTests/SwiftUIRulesTests.swift)使用系统修饰器的类型名，[日志测试](../packages/mobileuse-daemon/test/fixtures/)读取系统原始记录。样本应保留系统版本和来源。平台采集、实际触摸、回调、调试器和断连仍由对应宿主验证。新增跨运行时用例时，同步核对[定向名单](../scripts/ci-matrix.ts)和[分流测试](../scripts/ci-matrix.test.ts)。

三个平台共用 `catalog` 套件。运行 `pnpm e2e android --list`、`pnpm e2e ios --list` 或 `pnpm e2e flutter --platform ios --list` 可查看该平台支持的 `--case`，无需构建或连接设备。`pnpm review` 使用相同的选择方式。`--suite` 选择套件，`--test` 按 Vitest 测试名正则筛选。

| Demo | 场景清单 | 界面入口 | 报告用例 |
|---|---|---|---|
| Android | [scenarios.json](../demos/android/scenarios.json) | [DemoCases.kt](../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoCases.kt) | [catalog.e2e.ts](android/catalog.e2e.ts) |
| iOS | [scenarios.json](../demos/ios/scenarios.json) | [Demo.swift](../demos/ios/Sources/Host/Demo.swift) | [catalog.e2e.ts](ios/catalog.e2e.ts) |
| Flutter | [scenarios.json](../demos/flutter/scenarios.json) | [main.dart](../demos/flutter/main.dart) | [catalog.e2e.ts](flutter/catalog.e2e.ts) |

新增场景时在对应清单定义一次 ID、标题、分组和描述。菜单读取清单，`report: true` 的场景进入目录回归和报告。测试代码按 ID 绑定操作和独立断言。Flutter 的 `platform` 限定宿主，`page` 指定复用的页面，例如 `rebuild` 在 `dual` 上验证引擎重建，`menu: false` 避免同一页面在手动菜单重复出现。

已安装示例后，可直接启动场景并保留界面进行交互。自动化用例用相同的启动参数直达页面，再通过真实 `mobileuse` 命令操作，核对回调、状态、位移或截图。

```sh
adb -s "$SERIAL" shell am start -W -n io.github.mimichunterz.mobileuse.demo/.debug.CaseCatalogActivity --es scene state/counter
xcrun simctl launch --terminate-running-process "$UDID" io.github.mimichunterz.mobileuse.demo -scenario gestures
adb -s "$SERIAL" shell am start -S -W -n dev.mobileuse.snapshot_demo/.MainActivity --es scene groups
SIMCTL_CHILD_MOBILEUSE_SCENE=groups xcrun simctl launch --terminate-running-process "$UDID" dev.mobileuse.iosSnapshotDemo
```

## 分层回归

先用 `pnpm run check` 验证 CLI、Code Mode、daemon 和协议。脚本参数、日志回调异常、心跳边界和快照写入失败在主机上注入。设备回归用真实回调、日志或文件核对执行结果。iOS 的 `session` 验证注册与端口冲突，`--suite heartbeat` 在空闲 16 秒后重新使用同一引用，随 `--full` 运行。

| 覆盖 | 执行方式 |
|---|---|
| Android Eval 编码与深层集合 | `sdk/android/gradlew -p sdk/android :mobileuse-sdk:testDebugUnitTest` |
| Android 目录初态、Compose 句柄和无障碍动作 | `ANDROID_SERIAL="$SERIAL" sdk/android/gradlew -p sdk/android :demo-app:connectedDebugAndroidTest :mobileuse-sdk:connectedDebugAndroidTest` |
| Flutter 滚动边界、弹层和透明遮挡 | 在 `sdk/flutter/mobileuse_flutter` 运行 `flutter test test/catalog_test.dart` |
| iOS XIB、Storyboard 标记与 Swift overlay | `python3 -B sdk/ios/locate/prepare_test.py` |

Android instrumentation 与完整目录报告共用[独立标记](../demos/android/src/androidTest/assets/catalog.json)，只装入测试 APK。对话框遮挡与点击次数仍在目录设备用例中核对。Flutter 的 `input` 负责真实手势时序和落点，`run-input` 用双击验证脚本中断时已完成的次数。

## 设备日志

用 `pnpm e2e android --suite logs` 和 `pnpm e2e ios --suite logs` 分别安装独立的无 SDK 测试应用。用 Logcat 和 `log show` 核对退出前的记录、进程归属、多行错误、产生时间、筛选和 Code Mode 回调。Flutter 使用 `pnpm e2e flutter --platform android --suite logs` 或 `pnpm e2e flutter --platform ios --suite logs`，通过原生求值写入可独立核对的宿主日志。实时监听测试在就绪后通过同一把锁点击 Android 按钮或发送模拟器 HOME，核对新增回调，并检查超时、取消、管道关闭与解锁时的平台进程。启动用例覆盖已运行目标、Android 启动异常、iOS 并发启动、长行、终端排空和 Flutter 标准流。实测结果见[按需设备日志验收](../docs/research/on-demand-logs.md)。

Flutter iOS [宿主日志](flutter/logs.e2e.ts)在实时流就绪后调用原生 Swift 求值。片段通过 `await Task.yield()` 使用[异步路径](../docs/architecture/runtime.md)，LLDB 分离后由工作线程执行 `NSLog`。同步求值被中断时日志可能已经写入，不能据此重发。用例分别核对求值回执、实时记录、系统归档和 CLI 历史。[混排测试](flutter/eval.e2e.ts)保留同一宿主中无目标的同步工作线程求值和绑定原生控件的同步主线程求值。

## 应用内求值

选中 Android Eval、Flutter Android 混排求值或宿主日志用例时，[执行器](run.ts)在收集用例后、申请设备锁前执行一次 `mobileuse setup android`，独立限时 30 分钟。每轮使用临时主目录，不读取日常 `MOBILEUSE_HOME` 中的安装。Gradle、Maven 和本机 Kotlin 等来源缺件时需能访问 Maven Central。同轮各 CLI 使用已校验的独立副本，结束后清理。单跑 Dart 用例无需安装。

新增依赖 Kotlin 的用例时，在 Vitest 选项中声明 `tags: "android-kotlin"`。整套都需要时，在文件开头写 `// @module-tag android-kotlin`。

原生缺件用例在守护进程启动前提供可发现的 `KOTLIN_HOME`，验证自管目录缺件或损坏时拒绝求值，再用本地 JAR 离线修复。Flutter 混排用例同时验证缺件时 Dart 求值可用。分别在 API 24 和较新设备运行原生套件，可对照 `NotificationChannel` 的异常和成功路径。

用同一检出的 CLI 和 Debug SDK 验证[同步与异步求值](../docs/architecture/runtime.md#运行时与资源释放)。运行时指定设备，四条命令分别验证原生和 Flutter 宿主。

```sh
pnpm e2e android --suite eval --device "$SERIAL"
pnpm e2e ios --suite eval --device "$UDID"
pnpm e2e flutter --platform android --suite eval --device "$SERIAL"
pnpm e2e flutter --platform ios --suite eval --device "$UDID"
```

| 套件 | 异步行为与复核方式 |
|---|---|
| [Android](android/eval.e2e.ts) | 在主线程与工作线程间回调，复核恢复线程。通过内联片段、`.kt` 文件和代码模式执行挂起调用，用输入框值和应用日志核对写入、异常及取消。 |
| [iOS 模拟器](ios/eval.e2e.ts) | 在同一片段连续等待，核对恢复线程、返回对象与标签文字。通过应用记录检查取消和编译失败时的执行次数。代码模式读取 `.swift` 文件后复用返回的对象句柄。 |
| [Flutter 双宿主](flutter/eval.e2e.ts) | 在混排应用内按文件后缀执行 Dart 和原生异步片段，重新采集界面核对 `setState`。解锁或更换连接后，用文件信号让旧 Future 完成，在下次求值前通过应用日志确认旧结果没有触发惰性集合遍历。覆盖双引擎和 iOS 后台解锁。 |

## Android 源码定位

`pnpm e2e android --suite locate --device "$SERIAL"` 同时跑 XML、虚拟节点和 Compose 回归。加 `--test 'Android XML locate'` 时只装独立 XML 验收包，不会构建、安装或启动普通 Demo。XML 套件直接消费当前 Gradle 构建产生的 SDK AAR 与协议 JAR，不需要预装 APK、本地 Maven 发布或旧验收产物。设备端核对工程与 AAR 原始行、解锁再加锁后的引用和行号损坏后的回退。基线包和打标包都用 `mobileuse tap` 点击同一控件，从应用点击回调核对普通标签与带键标签。无有效标记时，API 24–28 返回不可用，API 29+ 返回 APK 候选。

`pnpm e2e android --suite locate-apk` 无需设备，负责全部 APK 产物检查。单跑 `locate` 的 XML 用例仅准备 baseline 和 tagged 两份 Debug APK。同轮选择两套时只构建一次。它对比打标前后的 Manifest 和全部布局，验证 Jetifier 转换、应用与生成布局的优先级、横屏和夜间资源、同名 AAR 布局、保留 ID 冲突、5 MiB 布局的增量重命名与删除，以及 Release 无标记。构建工具路径与 AGP 版本记录在 `run.json`。

默认以 Gradle 8.14 和 AGP 8.11.1 构建验收包。验证 AGP 9.4.0 时，指定本机 Gradle 9.6.0 可执行文件。两组均使用同一套 SDK 和 CLI 断言。

```sh
MOBILEUSE_E2E_GRADLE_9=/path/to/gradle-9.6.0/bin/gradle pnpm e2e android --suite locate --device "$SERIAL" --test 'Android XML locate'
```

## iOS 源码定位

`pnpm e2e ios --suite locate --device "$UDID"` 构建 Locate 和 LocateScene 两个独立宿主。需要 Python 3 和 Xcode 自带的 SwiftSyntax、ibtool、atos。[定位套件](ios/locate.e2e.ts)通过真实 CLI 验证 WindowGroup 内直接声明的控件、同名按钮、跨查询复用和替换后的引用失效、条件分支、列表重排与滚动、嵌套调用、Storyboard、重复实例化的 XIB、损坏和缺失的标记以及 UIKit 创建行。[身份套件](ios/identity.e2e.ts)单独验证 SwiftUI 控件重建、旧号拒发和回调次数。

同一轮可用 `--suite locate --suite identity` 复用 Locate 宿主。每个套件分别启动守护进程并持有设备锁。每条用例独立启动应用，核对进程和 SDK 连接，结束时终止应用并确认连接消失。构建参数与用户接入见 [iOS SDK](../sdk/ios/README.md#源码定位)。

## Flutter 源码定位

`pnpm e2e flutter --platform android --device "$SERIAL" --suite locate` 通过两次独立的 SDK 连接验证会话隔离、非法参数与错误后的有效查询。iOS 模拟器使用 `--platform ios --device "$UDID"`。目录场景 `groups` 核对自身和本地创建祖先的行列，`rebuild` 分别核对各引擎的独立调用位置，以及引擎销毁后的引用隔离和刷新保号。

## Flutter 独立 UI 包

使用 Flutter 3.50.3 时，设置 `MOBILEUSE_FLUTTER_UI_PACKAGES=1` 可让[生成脚本](../demos/flutter/prepare.sh)仅在生成的 Demo 中改用 `material_ui` 和 `cupertino_ui`。省略该变量时仍使用 Flutter SDK 内置控件。切换模式时需重新构建。

```sh
MOBILEUSE_FLUTTER_UI_PACKAGES=1 pnpm e2e flutter --platform android --device "$SERIAL" --suite catalog --test 'groups|form|capabilities'
MOBILEUSE_FLUTTER_UI_PACKAGES=1 pnpm e2e flutter --platform ios --device "$UDID" --suite catalog --test 'groups|form|capabilities'
```

[目录用例](flutter/catalog.e2e.ts)按 [ADR 0006](../docs/adr/0006-control-capabilities.md) 对照同一快照的压缩 YAML 与完整 JSON，核对按钮、开关和输入框的动作归属与内部去重。表单关闭邮箱和密码的自动填充，检查邮箱值、密码遮蔽与焦点切换。`locate` 从内部 `InkWell` 和 `EditableText` 追溯到应用创建控件的行列。

**验证非默认依赖来源。** 在临时目录并排复制 [ui_packages_test](../sdk/flutter/ui_packages_test/) 和 [mobileuse_flutter](../sdk/flutter/mobileuse_flutter/)，将 `material_ui` 1.14.0 源码放在同级的 `theme/`。把测试宿主 `pubspec.yaml` 中的 `material_ui: ^1.1.0` 改为 `material_ui: {path: ../theme}`，在宿主目录运行 `flutter pub get` 应报告 hosted 与 path 冲突。按[接入说明](../sdk/flutter/README.md#使用本地或-git-版-ui-包)统一来源后，运行 `flutter pub get && flutter test`，确认解析到 `../theme` 且快照断言通过。Git 依赖可用同样步骤核对锁定的提交。

## 点击验收

[iOS 坐标与引用点击验收](ios/input.e2e.ts)使用单台已启动的 3 倍屏测试模拟器。脚本安装 Geometry 示例，通过控件回调验证部分遮挡、透明拦截、穿透、裁剪、变换、虚拟控件、键盘和模态窗口。另验证引用复用、超时恢复、旧引用失效、窗口偏移、旋转和进程隔离，[重连套件](ios/reconnect.e2e.ts)单独关机和重启，核验断连、重新发现和再次输入。

```bash
pnpm e2e ios --suite input --device "$UDID"
```

发布前应在 Apple Silicon Mac 上构建并打包。Linux 构建不生成 `mobileuse-indigo`。[安装验收](ios/package.e2e.ts)复用[正式打包逻辑](../scripts/npm-pack.ts)，在工作区外离线安装单个 tgz。也可以通过 `MOBILEUSE_E2E_TARBALL` 指定当前提交的实际包。校验单包依赖、可执行权限与最低部署版本后，在受限 PATH 下经 CLI 和 Indigo 点击一次，用应用回调文件和界面状态核对。构建需具备[发布工具链](../docs/release.md#准备并提交版本)。

[遮挡示例](../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/TapAreaActivity.kt)分别验证分离区域和孔洞、透明导航层、加载遮罩、窗口切换、抽屉和搜索框、键盘弹出。用示例回调、原始触摸坐标与系统输入窗口记录判定结果。窗口切换场景用 Activity 按下记录和 Dialog、PopupWindow 的触摸记录确认点击由当时的上层窗口接收。测试键盘时临时开启硬件键盘连接下的软键盘显示，结束时恢复原设置。设备数据见[快照定位验证](../docs/research/ui-input.md#android-快照定位与选点验证)。

[Compose 示例](../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ComposeTapActivity.kt)用独立回调验证重组、滚动、透明导航层、手势、AndroidView 变换和双向遮挡。两个版本的测试条件见[混排验证](../docs/research/ui-input.md#compose-与-androidview-引用点击验证)。

运行[端到端测试](android/input.e2e.ts)。`state/counter` 用按下坐标和应用计数核对单击与双击。[引用示例](../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)核对原控件移动后按新位置点击、同名替换拒绝旧引用，以及每次手势的 SDK 请求次数。

```bash
pnpm e2e android --device emulator-5554
```

## 自定义手势验收

SwiftUI 点击和滑动套件各启动一个守护进程，每条用例重新启动应用，核对进程和 SDK 连接，终止后确认连接消失。点击套件持有同一把设备锁。滑动套件逐例取锁、释放，显式解锁或锁到期后核对重新取得的锁，避免上一条用例的短期锁影响下一条。

[Android 输入用例](android/input.e2e.ts)验证原控件移动后的实时定位、从控件外开始、后段越界零输入、旧引用失效和多组触摸的采集次数。[测试程序](shared/scoped-adb.mjs)通过真实 adb 延迟下发 `continue`，核对超时后的按下次数。分别在组间 `idle` 后、最终 `sent` 转发前后暂停，核对换锁时的回执、界面观察结果和下一条命令的排队顺序。

[SwiftUI 用例](ios/swiftui-tap.e2e.ts)验证错峰抬起后下一组双指缩放的实际回调。[UIKit 用例](ios/swipe.e2e.ts)在滚动开始后验证取消、超时、换锁和辅助进程退出时的释放与后续点击。

应用在拖动结束且触点数归零时记录 `ended`。每次恢复都要求此事件恰好出现一次，且早于后续点击回调。应用回调与辅助程序确认可以先后到达。显式解锁和辅助进程断开要求 `release=confirmed`。超时也检查确认。只有守护进程明确报告仍在等待设备回执，且耗尽时限及[额外 100 毫秒确认时间](../packages/mobileuse-daemon/src/input/input-execution.ts)，才接受 `release=unknown`。CLI 自身等待 RPC 超时、缺少结束信号、提前报告未知、点击先发生均失败。[主机测试](../packages/mobileuse-daemon/src/input/tracks.test.ts)分别检查及时和延迟确认时的回执及设备队列顺序。

iOS 26 的系统开关在主线程积压按下和抬起事件时可能不触发回调，即使此前没有滑动。终止 CLI 时没有操作回执，因此先通过引用点击普通按钮，核对 `touchUpInside`、按钮选中且开关仍关闭，再直接点击开关。超时、显式解锁、锁到期和辅助进程退出后仍直接点击开关。单指和双指用例各自核对五次 `valueChanged`，顺序为开、关、开、关、开。每次点击都核对目标、回调顺序、快照、差异和随后重新采集的状态，失败立即退出。

[Flutter 多指场景](flutter/input.e2e.ts)分别记录指针编号、时间、位置和缩放旋转回调，用于核对两端宿主的多指轨迹和中断清理。各入口按顺序执行，使用已启动的测试设备。

```sh
pnpm e2e android --device "$SERIAL" --suite input --test 'gesture|queries targets'
pnpm e2e ios --device "$UDID" --suite swiftui-tap --suite swipe --test 'gesture releases|UIKit gesture'
pnpm e2e flutter --platform android --device "$SERIAL" --suite input --test '^gesture '
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test '^gesture '
```

## 双击、长按与按键验收

[Flutter 双端用例](flutter/input.e2e.ts)通过应用回调区分双击和两次单击。长按用例对照同一控件的按下、抬起时间和互斥回调，另用相邻按钮验证中断后的队列顺序和引用复用。四个环境的实测时长见[长按时序与中断](../docs/research/ui-input.md#长按时序与中断)。

```bash
pnpm e2e flutter --platform android --device emulator-5554 --suite input --test doubletap
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test doubletap
pnpm e2e flutter --platform android --device emulator-5554 --suite input --test longpress
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test longpress
```

[Android 按键用例](android/input.e2e.ts)用预置文本、提交回调、弹窗和前台窗口验证四个键。

```bash
pnpm e2e android --device emulator-5554 --suite input
```

[iOS 按键用例](ios/multi.e2e.ts)向两台模拟器并发发送不同的按键，验证焦点、文本、回调、锁过期、设备隔离及 HOME 后的会话生命周期。运行方式见[专项验收](#专项验收)的 `multi` 套件。

## 滑动与拖动验收

滑动用例通过应用的子项取消记录、手势回调和滚动位移核对实际效果。iOS 的 `multi` 套件还验证旋转前的旧引用、横屏斜线终点和重启恢复，会重启两台测试模拟器。

Flutter iOS 的横滑检查失败时，日志按触点列出系统事件时间和 Flutter 处理时间。两列以本次按下为起点，单位为微秒。配合应用回调可区分移动事件本身较晚和事件到达应用较晚。应用收到抬起或取消后才写入本次记录，中途退出时日志只保留此前已结束的手势。

```bash
pnpm e2e android --device emulator-5554 --suite touch
pnpm e2e ios --device "$UDID" --suite swipe
pnpm e2e flutter --platform android --device emulator-5554 --suite input --test swipe
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test swipe
```

[双端拖动用例](flutter/input.e2e.ts)用应用收到的单指事件、时间戳和手势回调核对起止位置、各阶段时序、中断与引用有效期。[四个环境的时序与中断实测](../docs/research/ui-input.md#拖动时序与中断)记录了回调和设备队列顺序。

```bash
pnpm e2e flutter --platform android --device emulator-5554 --suite input --test drag
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test drag
```

## 专项验收

iOS 日常回归使用原生 Demo 和独立的无 SDK 日志宿主，覆盖会话、控件、混排、布局、手势和目录场景。依赖独立启动方式、窗口配置或进程生命周期的套件单独执行。单机可选 `--suite startup`、`geometry`、`occlusion`、`pages`、`lifecycle` 或 `swipe`。其中 `swipe` 同时验证 SwiftUI 和传统 AppDelegate 的中断处理。Flutter Android 的 `release` 只检查构建产物，无需设备。

[生命周期套件](ios/lifecycle.e2e.ts)每条用例单独准备和清理宿主。应用发现取消测试在模拟器发现范围内临时监听一个空闲的本机端口，收到连接后再取消排队请求和正在执行的发现。采集中取消通过暂停并恢复当前应用验证。用例内的前后台切换、重启、旧引用拒绝仍受测试时限约束。

```sh
pnpm e2e ios --suite input --device "$UDID"
pnpm e2e ios --suite reconnect --device "$UDID"
pnpm e2e ios --suite multi --device "$IOS16_UDID" --second-device "$IOS26_UDID"
pnpm e2e ios --suite package --device "$UDID"
pnpm e2e ios --full --device "$IOS16_UDID" --second-device "$IOS26_UDID" --android-device "$SERIAL"
pnpm e2e flutter --platform android --suite release
```

iOS 的 `multi` 需要两台已启动的 3 倍屏模拟器，会重启两台设备。`package` 只用一台，不重启。`isolation` 另需一台已安装 Android 原生示例的设备。`--full` 在日常回归之外加入当前平台的这些专项套件。Compose 版本对照见[兼容性验证](../docs/research/ui-input.md#compose-与-androidview-引用点击验证)，Flutter 链接方式见[设备验收](#flutter-双端设备与发布验收)。

### Flutter 双引擎切换

[双引擎输入](flutter/input.e2e.ts)在点击 A 后销毁 B，创建延迟 11 秒初始化的 C。要单独验证采集与解绑重叠，在 iOS 的 `dual` 页面用 `tree` 取得 `dual-A` 和 `dual-B` 各自的文本引用。同一设备的命令串行执行，两次 `eval` 都在安排好回调后立即返回。

1. 用 `eval --library main.dart @B` 绑定 B 的引用。用 `addPersistentFrameCallback` 在接下来的 15 秒持续调用 `WidgetsBinding.instance.scheduleFrame()`，并主动调度第一帧。
2. 用 `eval --library main.dart @A` 绑定 A 的引用。注册定时器，等到应用临时目录出现约定的信号文件，再取消定时器并调用一次 `channel.invokeMethod<void>('restart')`。
3. 发送 `tree` 请求，在客户端写出请求后创建信号文件。若 B 在回复前离开窗口，采集应立即报告 `Flutter host changed during capture`。C 未就绪时检查 `NOT_FOUND`，就绪后核对 A 的引用保持不变、B 的旧引用失效。

### 新启动的模拟器与旧协议 SDK

准备两台测试模拟器。A 安装当前 SDK 的应用，B 单独安装使用旧协议的应用。B 关机时先执行 `mobileuse devices`，确认守护进程只发现 A。再启动 B 和两端应用，等待两个应用进入前台。此时保持原守护进程，在首次应用扫描前不再枚举设备。

```sh
mobileuse apps -d "$A" &
first=$!
mobileuse apps -d "$B" &
second=$!
wait "$first"
status_b=0
wait "$second" || status_b=$?
test "$status_b" -eq 6
```

A 只列出当前应用。B 必须返回 `PROTOCOL_MISMATCH`，冲突记录中的 UDID、应用标识和 PID 应与 B 的启动结果一致。再单独查询 B，冲突应相同。并发查询返回空列表、将冲突归到 A 或登记被拒绝的应用都算失败。

## Flutter 双端设备与发布验收

从仓库根目录运行以下测试。测试会构建并安装所选平台的 [Flutter 示例](../demos/flutter/)。使用 Node.js 24、ImageMagick 7。Android 需要 arm64 设备、JDK 21 和 Android SDK，Release 检查另需 `apkanalyzer` 和 `unzip`。Flutter 版本矩阵见 [CI](../.github/workflows/ci.yml)，其中[独立 UI 包用例](../sdk/flutter/ui_packages_test/test/snapshot_test.dart)验证应用控件的字段和动作归属。

```sh
pnpm e2e flutter --platform android --device "$SERIAL"
pnpm e2e flutter --platform android --device "$SERIAL" --suite eval
pnpm e2e flutter --platform android --suite release
pnpm review flutter --platform android --device "$SERIAL"
```

[输入用例](flutter/input.e2e.ts)在两个宿主复用相同的 CLI 操作，核对部分裁剪、透明覆盖、同位置子树替换、双引擎重建和触摸回调，iOS 另测旋转。[快照用例](flutter/catalog.e2e.ts)覆盖分组与搜索、焦点、Material 和 Cupertino 语义、滚动边界、弹层与遮挡、原生混排、引擎替换、切页和超时恢复。[求值用例](flutter/eval.e2e.ts)覆盖[异步结果与取消](#应用内求值)、4 变量绑定、冻结快照不变性、`--library` 跨库、跨短连接句柄、超过 64 KB 的结果、边界值编码、错误分类、原生与 Flutter 路由、多引擎消歧、平台前后台行为，以及真实 `flutter attach`（DDS 302）协同与热重载。使用 `--suite input`、`--suite catalog` 或 `--suite eval` 单独执行。[像素校验](flutter/pixels.ts)测量截图中的原生控件与缩放色块，坐标和尺寸允许误差 2 px。

### Flutter iOS 模拟器验收

在 Apple Silicon Mac 上启动 iOS 16 或更高版本模拟器。[示例脚本](../demos/flutter/build-ios.sh)默认选择 SwiftPM，按 Flutter revision 和链接方式隔离构建目录，避免切换 SDK 时复用旧的 Xcode 预编译模块。已验证 Xcode 26.6、CocoaPods 1.17 和 iOS 16.0、26.5。

```sh
pnpm e2e flutter --platform ios --device "$UDID"
pnpm e2e flutter --platform ios --device "$UDID" --suite eval
MOBILEUSE_IOS_FLUTTER_PM=cocoapods pnpm e2e flutter --platform ios --device "$UDID"
MOBILEUSE_IOS_FLUTTER_PM=cocoapods MOBILEUSE_IOS_COCOAPODS_LINKAGE=static pnpm e2e flutter --platform ios --device "$UDID"
pnpm review flutter --platform ios --device "$UDID"
```

CocoaPods 安装前用 `otool -L` 和内嵌框架核对链接方式，用 `nm` 检查插件类与 `PodsDummy_mobileuse_flutter` 符号。iOS 还会验证缺失的原生视图 ID 后续可以创建、300 层 Flutter 组件采集及 `includeHidden` 对遮挡引用的影响。报告写入本次运行的 `artifacts/<run>/review.html`。

## 报告与失败排查

```sh
pnpm review android --device "$SERIAL"
pnpm review ios --device "$UDID" --case shapes
pnpm review flutter --platform ios --device "$UDID"
pnpm review --from "artifacts/$RUN/review.html"
```

`pnpm review` 在对应场景的验收过程中采集截图、快照与交互证据。输出目录为 `artifacts/<run>/`，其中 `run.json` 记录代码版本、设备和执行参数，`results.json` 记录用例状态和错误。`timings.jsonl` 逐行记录发现设备、构建、安装和测试阶段的耗时与状态。Vitest 总时间包含宿主准备和用例，不能把嵌套耗时相加。报告可离线打开，点击节点引用查看截图位置。只修改显示和格式时，用 `--from` 读取已有报告并在新目录生成副本，保留原始采集证据。历史实验引用的 HTML 见[当时的提交](https://github.com/MimicHunterZ/MobileUse/tree/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e)。
