# Swift 标准输出与 Dart 日志的采集边界

**iOS 模拟器可以从显式启动时采集普通标准流，已运行应用沿用原控制台。** 本文保留原型实验，现行行为见 [ADR 0024](../adr/0024-device-logs.md) 和[日志架构](../architecture/device-logs.md#ios-控制台启动)。

## iOS 控制台验收

2026-12-27，基于 `b2e8bf5` 和本轮改动。使用 Xcode 26.6、iOS 16.0 与 26.5 模拟器。对照依据包括 [Apple 的结构化日志演示](https://developer.apple.com/videos/play/wwdc2023/10226/)、[Run Scheme 的标准流转发说明](https://developer.apple.com/documentation/xcode-release-notes/xcode-15-release-notes)、本机 IDEConsoleKit 的过滤字段和 `simctl help launch`。实测通过 CLI、模拟器和独立日志流完成，没有操作 Xcode 图形界面。

### 统一日志和过滤

显式启动前先订阅 `log stream --level debug --style ndjson`。Xcode 控制台的进程、PID、线程、库、子系统、类别、类型和消息都能用 [CLI 条件](../../.agents/skills/mobileuse/references/logs.md#ios-模拟器与-xcode-控制台) 表达。进程取 `processImagePath`，库取 `senderImagePath`，避免把调用库当成应用。系统里的 `Default` 在 Xcode 查询中对应 `notice`。

- **订阅就绪。** 在两版模拟器上分别订阅不存在的进程和安装目录，静默时也能收到 `Filtering the log data` 提示。曾经只要系统订阅先返回一条日志就会报告 `active`，此时应用订阅可能仍在启动。现在等待两路均有输出且至少读到一条有效事件。测试通过独立子进程延后一路的输出，核对在旧的一秒等待时间后仍未放行。
- **历史成本。** 用命令行输出逐行计数，不保存原始文件。iOS 26.5 的 `log show --last boot --info --debug` 输出 1,460,737 行、约 2.06 GB，耗时 38.39 秒。iOS 16 帮助未列出 `boot`，相同调用实际输出 765,010 行、约 1.02 GB，耗时 16.70 秒，不据此断言两版时间范围相同。独立 Swift 样本的 Debug 记录出现在实时流中，历史回查没有这条消息。因此采用实时订阅和启动前读取位置。
- **安装期间的流量。** iOS 16 初版全设备查询 7 次启动有 3 次缺少两条 Logger 消息，同 PID、同子系统的独立订阅仍能读到。接着同时启动四个独立的 `log stream`，每轮重装未链接 SDK 的 Console 应用后冷启动，读取约 2 秒。下表列出四轮中该 PID 的记录数。单条设备订阅即使未报告丢失也会漏掉启动消息。

| 原生订阅条件 | 第 1 轮 | 第 2 轮 | 第 3 轮 | 第 4 轮 |
|---|---:|---:|---:|---:|
| 所有进程 | 111 | 126 | 121 | 127 |
| 路径含 `.app/` | 377 | 389 | 389 | 389 |
| 进程名 Host | 389 | 389 | 389 | 389 |
| 示例专用子系统 | 2 | 2 | 2 | 2 |

按安装路径拆成两个互补的谓词后，6 次独立采样中应用订阅均收到 389 条，另一订阅中该 PID 的记录均为 0。再用正式 CLI 连续重装并启动 8 次，8/8 均收到与独立子系统流逐条相同的 Debug 和 Notice，以及 `print`、`debugPrint`、stderr 三条控制台消息。系统进程归类另按可执行路径验证。一次应用切换中，`CoreSimulatorBridge` 单独产生 3,862 条、约 2.07 MB 的记录，归入系统缓冲区后不再淘汰应用记录。

### 标准流与生命周期

用同一个临时应用比较 `--console`、`--console-pty` 和两个独立的 `--stdout`、`--stderr` 终端。第一种要等到显式刷新才能看到 Swift 打印，第二种合并两路输出，独立终端能及时收到带换行的 Swift 打印，也能区分 stderr。仅在普通 `simctl` 启动时设置 Xcode Scheme 的变量没有转换标准流。iOS 26.5 通过系统调试器的转发组件启动，实测收到 `com.apple.developer` 的 stdout、stderr 和原始统一日志。iOS 16 相同入口未转发标准流。正式实现不向应用加载调试器组件。

| 实际操作 | 修复前 | 修复后 |
|---|---|---|
| 打印一行含 12,000 次“打印😀”的文本 | 一次输出拆成上百条 | 逐字核对完整单行，筛选可跨底层分块 |
| 只关闭无换行尾行所在的 stderr | 等待 stdout 结束 | stderr 关闭即交付末行 |
| 同锁启动期间清空 | 进程已启动，回执返回 `STALE_REF` | 先返回实际 PID，再清空，旧游标报告 `cleared`，新游标可用 |
| 锁的 TTL 为 200 ms，出队后自然到期 | 启动被取消 | 独立查询先观察到锁已过期，再收到与 `launchctl list` 一致的 PID |
| 查询应用路径期间，从另一终端先启动同一应用 | CLI 返回成功，两个标准流仍指向 `/dev/null` | `DEVICE_BUSY` 携带原 PID，应用继续运行 |
| 中断统一日志进程后重新确认 | 后续 Swift 打印消失 | 同一 PID 的标准流仍可查 |
| 解锁后应用继续写入 | `write` 返回 -1，errno 为 5，`FileHandle.write` 触发异常 | 回传管道关闭，`write` 完整写入 9 字节，FileHandle 可用，应用退出后终端进程结束 |

两版模拟器上，`simctl launch --stdout=… --stderr=…` 都可能成功复用现有 PID，`lsof` 显示旧进程保留原文件描述符。并发用例在 `get_app_container` 运行期间暂停隔离的守护进程，先用 `simctl` 启动同一应用，再恢复守护进程。另一次在 iOS 26.5 准备启动时中断原日志订阅，CLI 返回 `DISCONNECTED`，`launchctl list` 中没有目标进程。

复现入口见 [iOS 设备日志测试](../../e2e/ios/logs.e2e.ts) 和 [Flutter 宿主测试](../../e2e/flutter/logs.e2e.ts)。Flutter iOS 的 Dart `stdout.writeln` 和 `stderr.writeln` 与原生 `NSLog` 分通道核对。只在 VM Service 的 `Logging` 流出现的事件仍需独立订阅，见下文。

## 早期原型对照

2026-12-26，基于 `0027bba` 及本地应用、系统双 FIFO 改动。设备为 Android API 37 和 iOS 26.5 模拟器，使用 Xcode 26.6、Swift 6.3.3、Flutter 3.47.6、Dart 3.13.5、DDS 5.4.0。测试使用 Debug 示例、独立临时应用和诊断脚本。表中 MobileUse 指原有 `mobileuse logs` 回执，其他列列出独立观察到的输出。本节记录当时的实验结果。

## 自定义日志框架

框架先按配置决定是否记录、往哪里写。同一条业务消息可写往多个目标。只读其中一个入口会漏掉其他目标的独有记录，合并所有入口又可能重复计数。

| 框架 | 可配置的输出 |
|---|---|
| SwiftyBeaver | [控制台](https://github.com/SwiftyBeaver/SwiftyBeaver/blob/master/Sources/ConsoleDestination.swift#L69-L123)支持 `print`、`NSLog` 和 `Logger`，另有[文件输出](https://github.com/SwiftyBeaver/SwiftyBeaver/blob/master/Sources/FileDestination.swift#L88-L118) |
| CocoaLumberjack | [DDTTYLogger](https://github.com/CocoaLumberjack/CocoaLumberjack/blob/master/Sources/CocoaLumberjack/DDTTYLogger.m#L1143) 直接写 stderr，[DDOSLogger](https://cocoalumberjack.github.io/Classes/DDOSLogger.html) 使用系统日志 |
| Dart logger | [MultiOutput](https://github.com/SourceHorizon/logger/blob/main/lib/src/outputs/multi_output.dart) 可同时调用[控制台打印](https://github.com/SourceHorizon/logger/blob/main/lib/src/outputs/console_output.dart)与[文件写入](https://github.com/SourceHorizon/logger/blob/main/lib/src/outputs/file_output.dart) |

上表依据框架源码。下表用独立标记直接验证输出入口。通过 `logs --mark` 确认平台就绪，再用相同游标和标记查询。Android 独立对照指定 PID 的 logcat，iOS 同时读取启动进程的两个标准流。每个文件样本均写入应用临时目录并从文件读回核对。

| 来源 | MobileUse 实测 | 其他观测 |
|---|---|---|
| Android `Log.i`、Kotlin `println`、Java `System.err.println` | 分别收到指定标签、`System.out`、`System.err` | 同一内容同时用 `println` 与 `Log.i` 输出时，logcat 和 MobileUse 都收到两条 |
| iOS `Logger.notice` 公开字段、`NSLog` | 两者均收到，前者保留 subsystem 与 category | `--console` 下 stderr 同时收到 `NSLog`。同一内容同时用 `print` 和 `NSLog` 输出时，stdout、stderr、统一日志各有一条 |
| iOS `Swift.print`、`Swift.debugPrint`、`fputs`、`FileHandle` 写标准流 | 未收到 | 分别在 stdout 或 stderr 读到。单独捕获 stdout 会漏掉只写 stderr 的框架 |
| 两端仅写文件 | 未收到 | 文件内容一致。只发到[远端](https://github.com/getsentry/sentry-dart/blob/main/packages/dart/lib/src/transport/http_transport.dart)同样可以绕过日志通道，此项为源码分析 |
| 两端 Dart `print`、`debugPrint` | 均收到，Android 标签为 `flutter` | VM 的 `Stdout` 流也收到两条 |
| 两端 Dart `stdout.writeln`、`stderr.writeln` | 未收到 | 分别进入 VM 的 `Stdout`、`Stderr`。iOS 控制台的对应文件描述符也收到了内容 |
| 两端 [`dart:developer.log`](https://api.dart.dev/dart-developer/log.html) | 未收到 | 只在 VM 的 `Logging` 流读到 |

不能按文本与时间强制去重。连续两次点击也可能打印完全相同的内容。建议默认只补平台通道缺少的独立事件，若要看原始标准流，单独标明来源。

## Flutter 的最小接入方式

[现有 Flutter 日志用例](../../e2e/flutter/logs.e2e.ts)验证宿主 `Log.i` 或 `NSLog`。补充实验在同一应用中用 Dart 求值分别调用上述 Dart 接口，并用仓库的 [VmServiceClient](../../packages/mobileuse-daemon/src/eval/flutter-vm.ts) 独立订阅 [VM 事件流](https://github.com/dart-lang/sdk/blob/main/runtime/vm/service/service.md#streamlisten)。日志订阅不注册编译器，也不启动新的 Dart 进程。

### 发现与订阅

[现有求值桥](../../sdk/flutter/mobileuse_flutter/lib/src/eval_bridge.dart)获取地址时也会固定求值目标，必要时启动 VM Service。[Eval](../../packages/mobileuse-daemon/src/eval/flutter.ts) 执行结束即关闭客户端与 Android 转发。建议复用端点解析和 VM 客户端，由设备锁下的日志采集独立管理连接。

- 按需从已连接的 Flutter 插件读取 [`Service.getInfo()`](https://api.dart.dev/dart-developer/Service/getInfo.html)。两端冷启动均在首次 Dart Eval 前成功订阅，实验从本次启动公告取得端点，随后与插件所在进程的返回值核对一致。正式接入可直接取地址，避免依赖已经滚过的公告。服务未启动时保留平台日志并明确提示缺少 Dart 事件。是否由日志功能主动启动服务需另定。
- 用 [`getVM`](https://github.com/dart-lang/sdk/blob/main/runtime/vm/service/service.md#vm) 的 PID 核对进程，绑定当前 SDK 会话。一个 VM 订阅一次，按事件里的 isolate 区分执行来源。只监听 `Logging`，应用记录沿用[应用 FIFO、游标和查询](../architecture/device-logs.md#读取和回收)。同一消息的原始级别、logger 名称与事件时间可保留，排序仍用守护进程接收顺序。
- 先装好 `onStreamNotify`，再发 `streamListen`。本次实测可把订阅成功响应作为本连接的保留起点。每次新建连接都重新判断。原生 [`logs.probe`](../../packages/mobileuse-daemon/src/logs/probe.ts) 只覆盖平台通道，需单独报告 Dart 就绪与断连缺口。结束订阅时取消监听、关闭连接并回收自有转发，换锁后忽略旧回调。

### 调试共存与历史回放

两端使用独立的 `flutter attach --debug-uri=<示例端点> -d <设备>`，从 Flutter 工具终端执行 `r`、`R` 和 `d`。验证了实际调试工具和 Dart Development Service（DDS），未操作 DevTools 图形界面。

| 场景 | Android 与 iOS 实测 |
|---|---|
| 直连 VM | 先写入再订阅，旧消息未回放。各连续写入 200 条短消息，均按序收到 200 条。取消期间收不到新消息，重新订阅后恢复 |
| 先订阅，再启动调试 | 两端均收到 `DartDevelopmentServiceConnected` 和新地址，旧 WebSocket 关闭。调试器正常附着，原端点转为重定向。通过 DDS 重连后，Eval 与日志均能使用 |
| 先启动调试，再订阅 | DDS 向新客户端回放旧消息。实测顺序为 `OLD-A → OLD-B → 订阅成功 → FRESH`。换客户端后，前一次订阅和断开期间的记录再次出现。排除确认前的事件后，两端只保留确认后的新消息 |
| 热重载、热重启 | `r` 完成，未修改应用源码，重载 0 个库。延时回调和 `Isolate.run` 的日志来自两个 isolate。`R` 更换主 isolate 后，同一 WebSocket 仍能收到日志，求值返回预期值 |
| 调试器退出 | 只重试最初的 VM 地址，两端均遇到不可达。重新获取当前地址后均恢复订阅。Android 本次需要按现有 Eval 逻辑识别开发机上的 DDS 端口，单做设备转发失败。iOS 重连需沿用[前台检查](flutter-runtime-probe.md#双端实验结果) |

[Dart 3.9.0](https://github.com/dart-lang/sdk/blob/3.9.0/sdk/lib/vmservice/vmservice.dart#L203-L260) 与 [3.13.5](https://github.com/dart-lang/sdk/blob/3.13.5/sdk/lib/vmservice/vmservice.dart#L201-L258) 都实现了接管通知。DDS 当前在[处理订阅](https://github.com/dart-lang/sdk/blob/main/pkg/dds/lib/src/stream_manager.dart)时[发送历史](https://github.com/dart-lang/sdk/blob/main/pkg/dds/lib/src/logging_repository.dart)，回放顺序属于实现细节。应保留带旧消息的跨版本测试。若需要跨实现的严格边界，可再评估插件主动发送标记。代价是调试工具也会看到该条消息，并且会[推进 isolate 的日志序号](https://github.com/dart-lang/sdk/blob/main/sdk/lib/_internal/vm/lib/developer.dart#L46-L60)。

### 长消息

两端各发送带中文与 emoji 的 3016 个 UTF-16 码元及指定级别 988、序号 73 的消息。[`logRecord`](https://github.com/dart-lang/sdk/blob/main/runtime/vm/service/service.md#logrecord) 保留了级别和序号，消息预览只有 128 个码元，`valueAsStringIsTruncated=true`。用同一连接、原 isolate ID 和对象 ID 调用 [`getObject`](https://github.com/dart-lang/sdk/blob/main/runtime/vm/service/service.md#getobject)，两端均与原文逐字相同。测试中的 `StateError` 只有对象引用，栈有文本。默认只记录已有的异常文本或类型，避免在采集时隐式调用应用的 `toString()`。

Android 另用紧密循环突发写入带递增序号、中文与 emoji 的长消息，每条约 270 个 UTF-16 码元。在订阅回调中安排补读，逐条比对原文。下表为各组单次观测，耗时从首个事件算到最后一个补读返回。

| 事件数 | 同时补读数 | 完整正文 | 引用过期 | 总耗时 |
|---:|---:|---:|---:|---:|
| 100 | 1 | 100 | 0 | 116 ms |
| 3000 | 1 | 3000 | 0 | 3085 ms |
| 3000 | 8 | 3000 | 0 | 792 ms |
| 14000 | 8 | 4180 | 9820 | 4313 ms |

所有事件均按序收到。[VM 协议](https://github.com/dart-lang/sdk/blob/main/runtime/vm/service/service.md#ids-and-names)规定事件使用每个 isolate 默认的临时对象 ID 区，容量为 8192 个 ID，单条日志可能涉及多个对象。扩大 MobileUse 日志容量无法延长这些引用的寿命。

建议按接收顺序提交结果，限制在途补读的内存占用。引用失效时保留可读预览并明确标注该条正文缺失，筛选和导出也要传递该状态。该降级行为及级别映射仍待确认，表中的并发数仅用于对照。

## iOS 模拟器的三种选择

[Swift 默认打印](https://github.com/swiftlang/swift/blob/main/stdlib/public/core/OutputStream.swift#L535-L559)写入 stdout。[Xcode 会显示调试进程的输出](https://developer.apple.com/forums/thread/822663)，[系统统一日志](https://developer.apple.com/documentation/os/logging)有独立的写入和读取路径。MobileUse 目前[订阅统一日志](../../packages/mobileuse-daemon/src/logs/platform/ios.ts)。能配置框架时，建议给 Debug 构建选用 `Logger` 或相应的系统日志输出，保留[隐私设置](https://developer.apple.com/documentation/os/generating-log-messages-from-your-code)。这条路径无需 MobileUse 接管标准流。

### 控制应用启动

临时 SwiftUI 应用链接当前 SDK。先确认 `logs --mark`，再用 `mobileuse tap` 点击同一个按钮。按钮用不同标记写入各个目标，并在 1.2 秒后执行 `fflush(nil)`。在刷新前后检查标准流和 `logs --after`。三组都能从系统日志取到 `NSLog`、`Logger.notice` 及文件写入成功的独立标记。

| [启动方式](https://developer.apple.com/videos/play/wwdc2019/418/?time=2270) | 标准流实测 |
|---|---|
| `xcrun simctl launch --console <udid> <bundle>` | 能分开 stdout 和 stderr。直接写入 fd 1 的数据先出现，带换行的 Swift 打印在显式刷新后才出现 |
| `xcrun simctl launch --console-pty <udid> <bundle>` | 带换行的打印在刷新前已收到，stdout 与 stderr 合并。无换行的片段可能跟随后续输出一起出现 |
| 普通启动，再对同一应用执行 `launch --console` | 复用原 PID。按钮在第二次命令后才点击，显式刷新后两个标准流均为空 |

本机 `xcrun simctl help launch` 说明两个控制台选项均会转发信号。独立重试时只向 `simctl` 子进程发送 `SIGTERM`，两种方式下应用 PID 和 SDK 连接均消失。正式实现采用上文的独立终端，避开 simctl 的信号转发。

### 接管已运行进程的文件描述符

用 `xcrun --sdk iphonesimulator swiftc -target arm64-apple-ios15.0-simulator` 编译临时 Swift 程序，通过 `xcrun simctl spawn` 运行。用 [`dup`](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/dup.2.html) 保存原 fd 1，再以 `dup2` 接入[管道](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/pipe.2.html)或原始模式伪终端。独立线程读取、统计并向原输出完整回写。以下为进程内受控实验，原终端通过 `openpty` 构造，未附加 Xcode 图形调试器。

- **首次打印的缓冲行为**取决于终端属性。首次打印前用管道替换终端，`isatty(1)` 由 1 变 0。首行 120 ms 后仍为 0 字节，显式刷新才收到。恢复终端后下一行仍需刷新。原始模式伪终端保留了按行可见的行为。参见 [Darwin 分配缓冲的判断](https://github.com/apple-oss-distributions/Libc/blob/main/stdio/FreeBSD/makebuf.c#L181-L233)。
- **阻塞时间**受读端影响。逐行打印 2048 条，每条 512 B。管道和伪终端的转发线程各延迟 300 ms 读取，单次打印最长分别为 303 和 304 ms。原目的地暂停时，即便没有转发也可能阻塞。将管道写端换成非阻塞模式，延迟读取 200 ms，两端只收到 69,632 / 1,048,576 B，写端返回 `EAGAIN`。参见 [Darwin 管道实现](https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/sys_pipe.c#L1047-L1076)。
- **恢复顺序**影响末尾输出。管道和伪终端各正常启停 100 轮，原输出各收到 300/300 行。另测未排空就恢复时，新行先于旧行出现。转发线程延迟 100 ms 且应用打印后立即 `fflush`、`_exit`，直接写原输出收到末行 5 B，管道版收到 0 B。

该方案可覆盖写入相同描述符的多个框架，也会影响其他库。只接管 fd 1 仍会漏掉 fd 2，额外接管 fd 2 可能重复记录 `NSLog`。不建议随设备锁自动安装重定向。

### Swift 打印回调

标准库的 [`_playgroundPrintHook`](https://github.com/swiftlang/swift/blob/main/stdlib/public/core/Print.swift#L51-L120) 在实验中能收到默认 `print`、`debugPrint`，包括无换行的调用。原输出 72 B 完整保留。自定义 `print(to:)`、`fputs`、`write` 均未经过回调。回调中再次打印会重入，休眠 120 ms 使单次打印耗时约 123 ms。它属于 [Swift 内部接口](https://docs.swift.org/main/documentation/the-swift-programming-language/lexicalstructure/#Identifiers)，不建议用作 SDK 默认采集入口。
