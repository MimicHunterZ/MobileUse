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

```sh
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

## 设备日志

使用本地 Debug 示例和独立的设备锁，分别验证 [ADR 0024](../docs/adr/0024-device-logs.md) 的应用归属、查询和清理行为。逐条执行，记录设备系统版本。Android 原生回归覆盖 API 24 和 37，iOS 覆盖 16 和 26.5。

```sh
pnpm e2e android --suite logs --device "$SERIAL"
pnpm e2e ios --suite logs --device "$UDID"
pnpm e2e flutter --platform android --suite logs --device "$SERIAL"
pnpm e2e flutter --platform ios --suite logs --device "$UDID"
```

- Android 用 `run-as` 启动独立的无 SDK 进程并写入日志，用设备 shell 写入系统记录。换锁后首次查询和首次导出都要能读到之前的输出。核对应用启动、包名、正则、大小写、项目范围和内部标记。清空后本锁不再返回旧日志。
- Android 在 Code Mode 中先发起日志等待，再提交输入。用界面和回调核对回执游标，验证重新筛选、导出、清空、换锁及小容量下的淘汰。用独立 logcat 核对探测标记是否复用。清空后从当前游标执行 `logs --scope all --follow`，确认订阅已 `active` 后再取应用标记并发送输入，验证多轮回调、取消后正常输入和按游标继续跟随时的锁到期行为。
- Android Demo 的 Debug 入口 `SecondaryTapActivity` 在 `:logs` 子进程中调用 `MobileUseSdk.init(application)`。同一包名下同时保留主进程和子进程，用独立 logcat 复核未选子进程的输入回调能在设备查询中按进程名找到，且不带 SDK 会话。选定两个 PID 后，检查应用选择歧义、候选游标和合并查询。
- iOS 用未链接 SDK 的 Console 示例验证冷启动。按 PID、TID、库名、类型、子系统和类别筛选，并逐条核对标准流与 JSONL 导出。在准备控制台时从另一个进程先启动同一应用，核对 `DEVICE_BUSY` 和原 PID。用 UIKit 示例验证启动中锁到期的 PID 回执、并发清空前后的游标、长中文行、单路关闭、订阅恢复及解锁后继续写入。中断一路订阅后核对两个旧进程均已退出。解锁时检查转发管道关闭，应用退出后原生进程随之退出。
- iOS 安装 Demo 和 Mixed 两个可执行文件都名为 Host 的示例。根据回调文件核对统一日志，按 PID、路径和会话区分两个应用及重启前后的记录。确认 Mixed 的回调仍可读后，让 Demo 连续写入超过共享应用容量的日志，核对 Mixed 的旧回调被淘汰及原游标返回的缺口。
- Flutter 通过宿主原生求值输出随机消息。iOS 显式启动宿主，另用 Dart 直接写 stdout 和 stderr。Android 同时安装原生示例，先验证未选中的应用回调只出现在合并查询中，再绑定该应用，核对合并查询与原游标的范围。

### Android 崩溃记录

常规回归用 `force-stop` 验证会话断开与重启。停止前单独取游标，按系统进程 PID、目标 PID 和包名查找 ActivityManager 终止进程的记录，与独立 logcat 的完整消息核对。

[崩溃专项](android/logs-crash.e2e.ts) 只在显式指定 `--suite logs-crash` 时运行，常规回归和 `--full` 均不触发。请使用专用 API 37 测试模拟器。

```sh
pnpm e2e android --suite logs-crash --device "$SERIAL"
```

标记恢复用例只在专用模拟器中临时将 `log.tag.MobileUseProbe` 调整为 WARN。核对已有命中时不会额外等待到锁过期、清空失败后原游标有效、未确认期间启动的子进程能按名称查到第一批记录，以及恢复 INFO 后同锁重新确认。退出时还原原属性。

崩溃用例通过 `am crash` 触发本仓库 Demo 的异常，按原会话游标读取多行异常栈，与 `logcat -b crash --pid` 输出逐条核对。另从崩溃前的游标核对 `system_server` 关于该 PID 和包名的进程死亡事件。进程断开后仍可用原游标查到崩溃前的业务回调。换锁后用 `is:crash`、`is:stacktrace` 和 `package:mine` 回查同一条设备异常，核对正文一致且没有绑定新会话。

## 应用内求值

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

`pnpm e2e android --suite locate-apk` 无需设备，与上述套件共用 APK 检查。它对比打标前后的 Manifest 和全部布局，验证 Jetifier 转换、应用与生成布局的优先级、横屏和夜间资源、同名 AAR 布局、保留 ID 冲突、5 MiB 布局的增量重命名与删除，以及 Release 无标记。构建工具路径与 AGP 版本记录在 `run.json`。

默认以 Gradle 8.14 和 AGP 8.11.1 构建验收包。验证 AGP 9.4.0 时，指定本机 Gradle 9.6.0 可执行文件。两组均使用同一套 SDK 和 CLI 断言。

```sh
MOBILEUSE_E2E_GRADLE_9=/path/to/gradle-9.6.0/bin/gradle pnpm e2e android --suite locate --device "$SERIAL" --test 'Android XML locate'
```

## iOS 源码定位

`pnpm e2e ios --suite locate --device "$UDID"` 构建 Locate 和 LocateScene 两个独立宿主。需要 Python 3 和 Xcode 自带的 SwiftSyntax、ibtool、atos。[定位套件](ios/locate.e2e.ts)通过真实 CLI 验证 WindowGroup 内直接声明的控件、同名按钮、跨查询复用和替换后的引用失效、条件分支、列表重排与滚动、嵌套调用、Storyboard、重复实例化的 XIB、损坏和缺失的标记以及 UIKit 创建行。构建参数与用户接入见 [iOS SDK](../sdk/ios/README.md#源码定位)。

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

[iOS 坐标与引用点击验收](ios/tap.ts)需要两台已启动的 3 倍屏测试模拟器。脚本安装 Geometry 示例，通过控件回调验证部分遮挡、透明拦截、穿透、裁剪、变换、虚拟控件、键盘和模态窗口。另验证引用复用、超时恢复、旧引用失效、窗口偏移、旋转和进程隔离，随后分别重启这两台模拟器验证恢复。

```bash
pnpm e2e ios --suite package --device "$IOS16_UDID" --second-device "$IOS26_UDID"
```

发布前应在 Apple Silicon Mac 上构建并打包。Linux 构建不生成模拟器辅助程序。[安装验收](ios/package.e2e.ts)将四个 npm 包安装到独立临时目录，检查可执行权限和最低部署版本，用安装后的 `mobileuse` 和辅助程序运行上述测试。验证工作区构建时改用 `--suite multi`。

[遮挡示例](../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/TapAreaActivity.kt)分别验证分离区域和孔洞、透明导航层、加载遮罩、窗口切换、抽屉和搜索框、键盘弹出。用示例回调、原始触摸坐标与系统输入窗口记录判定结果。窗口切换场景用 Activity 按下记录和 Dialog、PopupWindow 的触摸记录确认点击由当时的上层窗口接收。测试键盘时临时开启硬件键盘连接下的软键盘显示，结束时恢复原设置。设备数据见[快照定位验证](../docs/research/ui-input.md#android-快照定位与选点验证)。

[Compose 示例](../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ComposeTapActivity.kt)用独立回调验证重组、滚动、透明导航层、手势、AndroidView 变换和双向遮挡。两个版本的测试条件见[混排验证](../docs/research/ui-input.md#compose-与-androidview-引用点击验证)。

运行[端到端测试](android/input.e2e.ts)。`state/counter` 用按下坐标和应用计数核对单击与双击。[引用示例](../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)核对原控件移动后按新位置点击、同名替换拒绝旧引用，以及每次手势的 SDK 请求次数。

```bash
pnpm e2e android --device emulator-5554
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

iOS 日常回归以原生 Demo 覆盖会话、控件、混排、布局、手势和目录场景。日志用例另外安装 Mixed，验证两个同名进程的隔离。依赖独立启动方式、窗口配置或进程生命周期的套件单独执行。单机可选 `--suite startup`、`geometry`、`occlusion`、`pages`、`lifecycle` 或 `swipe`。其中 `swipe` 同时验证 SwiftUI 和传统 AppDelegate 的中断处理。Flutter Android 的 `release` 只检查构建产物，无需设备。

```sh
pnpm e2e ios --suite multi --device "$IOS16_UDID" --second-device "$IOS26_UDID"
pnpm e2e ios --suite package --device "$IOS16_UDID" --second-device "$IOS26_UDID"
pnpm e2e ios --full --device "$IOS16_UDID" --second-device "$IOS26_UDID" --android-device "$SERIAL"
pnpm e2e flutter --platform android --suite release
```

iOS 的 `multi` 和 `package` 需要两台已启动的 3 倍屏模拟器，测试会重启模拟器。`package` 从临时安装的 npm 包运行 CLI。`isolation` 另需一台已安装 Android 原生示例的设备。`--full` 在日常回归之外加入当前平台的这些专项套件。Compose 版本对照见[兼容性验证](../docs/research/ui-input.md#compose-与-androidview-引用点击验证)，Flutter 链接方式见[设备验收](#flutter-双端设备与发布验收)。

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

`pnpm review` 在对应场景的验收过程中采集截图、快照与交互证据。输出目录为 `artifacts/<run>/`，其中 `run.json` 记录代码版本、设备和执行参数，`results.json` 记录用例状态和错误。报告可离线打开，点击节点引用查看截图位置。只修改显示和格式时，用 `--from` 读取已有报告并在新目录生成副本，保留原始采集证据。历史实验引用的 HTML 见[当时的提交](https://github.com/MimicHunterZ/MobileUse/tree/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e)。
