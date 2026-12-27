# 按需设备日志验收

同一分支通过真实 CLI 和独立平台工具核对 [#115](https://github.com/MimicHunterZ/MobileUse/issues/115) 的三个阶段。设备入口见[日志套件](../../e2e/README.md#设备日志)。平台对照方法沿用[Logcat 实验](https://github.com/MimicHunterZ/MobileUse/blob/8b28ec56a8288e5c7a67871b10ad900fc0af57e1/docs/research/android-logcat-parity.md)和[模拟器实验](https://github.com/MimicHunterZ/MobileUse/blob/8b28ec56a8288e5c7a67871b10ad900fc0af57e1/docs/research/log-supplement.md)。

## 历史查询

2026-12-27，macOS，Node.js 24.21.0。两端使用未链接 SDK 的应用，启动时以 Login、Auth 打印带 PID 的样本。独立平台工具先确认样本，进程退出后用同一组 CLI 条件与 Code Mode 回调验证。两个标签与 error 组合仅命中多行错误，JSONL 还原内部换行，回查最近 1ms 结果为空。

| 环境 | 证据 |
|---|---|
| Android API 24、37 | 用 `logcat -d -v raw` 核对主进程、`:worker` 和启动崩溃。启动异常保留在 crash 缓冲区，正文含完整 AndroidRuntime 堆栈。能按进程筛选 system_server。API 24 的 date 不支持毫秒格式，改读 AlarmManager 的 nowRTC。 |
| iOS 16.0、26.5 模拟器 | 用 `log show` 按 PID 和子系统核对。多个应用的可执行文件都叫 Host，按 RunningBoard 身份区分应用。将子系统名传给 `--app` 查无结果，进程筛选可读 SpringBoard。 |
| Flutter Android、iOS | 在 Debug 示例中通过原生求值写入唯一标识，分别由 Logcat、统一日志和 CLI 读回相同正文及 PID。 |

Android 的 `com.android.settings` 与其他包共享 UID。用 `dumpsys activity processes com.android.settings` 核对 PID、UID 和唯一的 `packageList` 成员。对同一 PID 的历史分别按进程名和包名查询，API 37 按包名从 0 条恢复到 78 条，与按进程名查询一致。API 24 两次均为 21 条。

API 37 上用 `adb shell log` 写入标签 `MU115LongTag-` 后接 5,000 个 `X` 的记录。`logcat -B` 帧头为 28 字节，4,068 字节的载荷只含优先级 6 和 4,067 字节的标签，平台在 NUL 分隔符前已截断。CLI 保留这段标签，正文为空。历史查询和实时监听均继续返回其他匹配记录。

iOS 16 上同一进程历史的两次独立 `log show` 查询都返回 66 行。进程名和 PID 同时交给系统时耗时 18.55s，仅传 PID 时为 0.61s。指定 PID 时，系统只按 PID 预筛。未指定 PID 时，优先按进程名后缀预筛，仅有应用条件时读取第三方应用目录及目标系统应用的记录。守护进程再精确核对进程名、应用归属和其他条件。

iOS 26.5 模拟器冷启动后，`mobileuse logs --since 30s --process SpringBoard` 曾超过默认的 10s 期限。加入路径预筛后，再次冷启动并按默认期限复测，iOS 26.5 在 4.106s 内返回 12,633 条，iOS 16.0 在 1.723s 内返回 8,060 条。

另在 iOS 26.5 用 `log show` 固定时间窗口，在 `processImagePath ENDSWITH "SpringBoard"` 预筛前后各查一次全量日志。按时间、`machTimestamp`、PID、TID、路径和正文核对，保留重复次数。两次全量查询共有的 11,433 条 SpringBoard 记录均命中。计入 JSON 解析，预筛耗时 1.498s，两次全量查询分别耗时 3.551s 和 3.861s。

Flutter iOS 同包重装后，`log show` 仍可能指向旧目录。早期实现核对 Runner 的 arm64 UUID 和应用内可执行文件路径。两份应用共用同一二进制时，旧日志可能指向另一份应用的当前路径，卸载其中一份还会让剩下的应用看似唯一。曾用 `dwarfdump --uuid` 扩展已安装应用的候选路径。移除其他副本后，将同一应用改名为 `Renamed.app` 重装，两版系统仍将新旧记录都指向 `Console.app`。因此历史查询不再枚举当前映像或按已安装第三方应用的路径排除记录。

在 iOS 16.0、26.5 上用独立构建的 `readLogs` 和双向 RPC 核验无 SDK 的 Console 样例。修改 Bundle ID 后重新签名，保留二进制 UUID。用 `launchctl list`、按 PID 的 `log show` 和启动标记独立核对。

| 场景 | 结果 |
|---|---|
| 只启动 A，安装 B 后卸载 A | 原先单查 A 为空，加上原 PID 却能查到 A。修复后单查 A、A 与原 PID 组合、只查原 PID 均命中同一条 Auth 记录，按 B 查询为空。 |
| A 已卸载，随后启动 B | 同时指定两个 `--app` 和两条启动标记，各自命中一条，按 B 筛选只返回 B。 |
| 将 A 改名重装，再卸载共用映像的 B | 按 A 查询能同时读到新旧进程的错误。16.0 的 PID 为 5128、5385，26.5 的 PID 为 6371、6591。 |
| 新构建同时安装 A、B 和改名目录的 C | 三个进程的历史均显示 A 的同一条路径。按 B 查询只命中对应的 Auth 记录，按 A 查不到 B 的启动标记。按 C 查询能读到 16.0 的 PID 76413 和 26.5 的 PID 77452 的首条错误。 |
| 先启动 A，查询窗口内再让 A 转入后台 | 两版系统均可按 A 和 Login 回查后台回调。窗口前的启动日志不回传。 |

仅采用 `RunningBoardServices` 发出的 `com.apple.runningboard` 子系统、`connection` 类别的身份事件。两版系统使用相同的 `Identity resolved as %{public}@` 格式串，16.0 的正文为 `application<包名>`，26.5 为 `app<包名((null))>`。26.5 先扫全归档的身份记录需要 16.63s，超过默认期限。16.0 同时按 PID、子系统和类别回查窗口前记录也曾耗时 40.15s。改用 PID 预筛并在本地核对来源，同一时间上界、同两个 PID 耗时 2.71s。

按发送框架路径预查身份时，默认级别和包含 Info、Debug 的结果一致，但两版系统均耗时超过 30s。26.5 改用 `compact` 全量读取应用日志也要 21.89s，随后仍需按 PID 读取完整记录。最终采用单次 NDJSON 查询，在处理每批日志时核对身份。

对改名重装后的 A，仅指定 `--app` 读取大归档，两台设备都在默认 10s 到期时返回 `TIMEOUT`。将期限设为 90s 后读完全部匹配记录。两分钟窗口覆盖同一批启动样本，结果数量一致。另将子系统 `org.example.console` 用作 Bundle ID，按相同应用目录条件查完整归档，120s 期限内均返回空结果。

| 模拟器 | A 的记录数 | A 的完整历史 | A 最近 2 分钟 | 子系统名负例的完整历史 |
|---|---|---|---|---|
| iOS 16.0 | 126 | 17.292s | 0.537s | 13.857s |
| iOS 26.5 | 281 | 28.186s | 6.712s | 27.589s |

在 API 37 上用 Code Mode 查历史。首个 `onRecord` 等到脚本捕获 `TIMEOUT` 后再返回，旧版仍会触发同批的 280 次回调。复测时，首个回调异步等待或同步阻塞至 500ms 超时，均未触发后续回调。在首个回调内同步执行 `mobileuse unlock` 也只触发一次回调。[脚本用例](../../e2e/shared/logs.ts)中，`onRecord` 的 `TypeError` 和异步 `onReady` 的 `RangeError` 分别定位到第 3、5 行。

握手时暂停隔离的守护进程，执行 `logs --follow --timeout 120ms`。从源码启动 CLI 到退出的耗时从 3,087ms 降到 227ms。另在 Code Mode 中确认，日志请求超时后，共用连接的其他命令仍可执行。

### 跨帧与管道

在专用 API 37 模拟器上用 shell 的 `log -p w -t Stream115` 写入 3,400 条带批次标识、递增编号和 960 个 U+0001 的消息。用 `logcat -d -v raw -s Stream115:W` 按标识筛选作为对照。执行 `mobileuse logs --tag Stream115 --text "$id" --timeout 60s` 并重定向，得到 20,351,290 字节。逐行解析的 3,400 条 message 与对照顺序及内容完全一致，管道接 `rg -c` 结果相同。接 `head -n 1` 时上下游正常退出。

iOS 26.5 模拟器执行 `mobileuse logs --since 20m --timeout 3m`，管道逐行解析 96,522 条 oslog，共 36,503,493 字节。两次输出总量均超过单帧容量，实际数量取决于系统留存。

iOS 16 上用 `mobileuse run` 启动 Flutter 应用并监听，通过 eval 向 stdout 写入 2,096,000 个 U+0001，不换行。100ms 后向 stderr 写入等长样本并换行，再过 2ms 向 stdout 写入 62,001 个换行和 `END115`。两条长行逐字匹配，随后收到 62,000 条空行和结束标记。单独核对 stdout 批次，原先整帧 21,380,445 字节，超过 16 MiB，未交付任何记录。拆分后三帧依次交付 15,500、15,501、31,001 条，合计 62,002 条，顺序与内容一致。

Code Mode 在每次回调前用 `setImmediate` 让事件循环接收取消消息。在同一进程内复用已握手的 `CommandSession`，用上述 62,002 条 RPC 记录交替测试新旧版 `scriptLogs.consume`。五轮回调耗时中位数从 4.0ms 增至 818.1ms，每条约增加 13.13μs。用新版 CLI 复测 Flutter 示例，端到端耗时 4.934s，记录齐全。

macOS 上先关闭 stdout 管道的唯一读端，再执行 `logs --app "$app" --launch --follow`。CLI 未报告就绪，应用保持未运行。无匹配记录时将监听输出接到 `sleep 1`，CLI 约 1.1s 后退出。

macOS 上暂停读取伪终端，设置 500ms 超时。RPC 在 495～496ms 取消，`meta.ms` 为 501～502。父进程持有从端时，CLI 在 592ms 退出。CLI 关闭最后一个从端时，内核可能多用约 0.6s 排空输出。非阻塞关闭会丢失已排队数据，因此保留正常关闭方式。stderr 持续写满时可能收不到超时诊断，退出码仍为 7。

将 stderr 接到预先写满的匿名管道。`logs --launch --timeout 500ms` 因参数错误在启动后约 581ms 退出，退出码为 2。未持锁时，`logs --follow --timeout 200ms` 约 309ms 退出，退出码为 4。错误输出沿用命令的截止时间，期限内恢复读取可收到完整诊断。

Linux 6.12.58 arm64（glibc 2.36，Node.js 24.21.0）上用 Shell 匿名管道测试。启动前或运行中关闭读端，零字节写入仍返回 0，[Node-API 模块](../../packages/cli/native/log-pipe.c)通过 `poll` 检出关闭并报告 `EPIPE`。静默时探测 10,005 次，未写入额外字节，文件描述符数量保持 19。写满 65,536 字节后再探测 1,000 次，均未误报，读回数据完整。

Linux 测试环境禁止监听 Unix 套接字，CLI 仅验证到等待连接守护进程的阶段。启动 1s 后关闭读端，CLI 正常退出，总耗时 1,129ms。

## 实时监听

同一批测试设备。Android 用同锁点击无 SDK 应用，iOS 模拟器用同锁 HOME 触发应用进入后台。独立的 Logcat 与 `log show` 均确认回调，CLI 只返回就绪后的匹配记录。Android 还从 Code Mode 的 `onReady` 发送点击，`onRecord` 收到回调即返回 false。Flutter 双宿主的原生样本同时在实时流和历史查询中命中。

- 持续输出与无匹配两种情况下，设置 4s 均按原期限返回 TIMEOUT。另在 iOS 模拟器的历史查询中保持管道打开且不读，2s 到期退出。历史查询无匹配时，下游关闭也会停止扫描。管道中断时，正在写的最后一条记录可能不完整。
- 两个 Android 版本与两版 iOS 模拟器上分别执行 SIGTERM、停止读取并关闭管道、主动解锁。对照执行前和结束后的进程列表，Android 的 `logcat -B -T 1` 和模拟器的两路 `log stream` 均回到测试前状态。
- iOS 16 上通过 `readLogs` 与双向 RPC 按应用监听。就绪后新装应用，再换装不同 UUID 的构建。两次启动的首条记录均能识别 Bundle ID。监听遇到未知应用路径时先刷新安装清单，再判断本批记录的归属。

## Android 启动采集

API 24、37 的独立应用均在 Logcat 就绪后启动。系统可按包名解析测试应用的 Launcher Activity，API 37 直接把包名传给 `am start` 时仍会报无法解析。改为把系统返回的组件交给 `am start -n`，不要求 Activity 已显示。

冷启动时 `ps` 可能先显示 `<pre-initialized>`，此时从 ActivityManager 读取进程名，后续批次继续复核。连续三次用 `--process "$app" --tag Login` 过滤示例应用，均收到首批 info、warning 和后续 tap 记录，与独立 Logcat 一致。再请求启动返回 `DEVICE_BUSY`，停止监听后原 PID 保持不变。在就绪回调中取消，应用保持未运行。

API 37 上从 `onReady` 异步调用 adb，分别延迟 10、20、25ms 启动同包的 MainActivity。用 `dumpsys activity activities` 核对任务栈。原先 CLI 会再打开 LogActivity，复测均返回 `DEVICE_BUSY`，仅保留 MainActivity。在 API 24、37 上让同一守护进程的两个启动请求同时完成就绪回调，每次只有一个请求成功。

在 API 24、37 上，两个 UID 不同的包使用同一全局进程名。旧版按进程名误拒绝第二个包的启动。按包归属判断后，两个进程可同时运行，分别重复启动均返回 `DEVICE_BUSY` 和对应包的 PID。

在应用的 files 目录设置一次性崩溃标记后，用 `--launch --follow --tag AndroidRuntime` 采集启动日志。启动阶段抛出的异常与 crash 缓冲区正文一致，包含完整调用栈。未依赖 SDK 连接或应用成功显示。

## iOS 模拟器启动采集

在 iOS 16.0 和 26.5 上使用未接入 SDK 的 Console 应用。启动时用相同 PID 标识四条样本，分别来自 Logger 的 Login、Auth 类别、Swift `print` 和标准错误。两个标准流都有开发机接收时间，没有线程、库或日志级别。Flutter iOS 在应用内调用 Dart 的 `stdout.writeln` 和 `stderr.writeln`，从同一命令收到两个不同来源的唯一标识。

| 场景 | 独立核对 |
|---|---|
| 已运行和并发启动 | 已运行时返回 DEVICE_BUSY。在 Code Mode 的就绪回调中先用 simctl 启动并指定 stderr 文件，MobileUse 报告相同 PID，文件中仍有该进程的启动标识。 |
| 校验期间退出 | iOS 16 上暂缓本次 `lsof`，独立确认进程的两个伪终端后用 `simctl terminate` 结束应用。再等 250ms 恢复校验，原先只收到两条统一日志，复测还收到 stdout 和 stderr 各一条。 |
| 标准流首字符 | iOS 16 应用向 stdout 和 stderr 各写入 U+FEFF 和 2,100,000 个 `x`，次行写入 `DONE115`。用两个 `--text` 分别匹配 U+FEFF 后接 `x` 和 `DONE115`。旧版仅返回次行，复测两路首行的 2,100,001 个字符均逐字匹配，次行完整。 |
| 长行和单路关闭 | 12,000 组中文与表情符号逐字匹配。3,000,000 个 U+0001 经 JSON 转义后超过 16 MiB，CLI 仍输出一条记录。stderr 关闭时交付无换行末行，stdout 继续可读。 |
| 终端排空 | 分别在终端校验中和交付后取消，另测解锁、关闭管道和超时。每次均通过 HOME 触发应用回调，用独立文件读回两个 `write` 的结果，均为 6 字节，原 PID 仍在。应用退出后转发进程数恢复到启动前。 |

## 安装包

用 `scripts/npm-pack.ts` 构建本地 tarball，执行 `scripts/npm-check.ts` 离线安装检查。安装包中控制台辅助程序可执行，最低 macOS 版本为 15.6。用安装后的 CLI 在 API 37 和 iOS 26.5 上启动独立应用，按完整设备和进程目标回查，再用 Code Mode 读取相同的 Auth 多行错误。独立分发的手册通过校验，与包内 Markdown 文件一致。
