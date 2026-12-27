# 按需设备日志验收

同一分支通过真实 CLI 和独立平台工具核对 [#115](https://github.com/MimicHunterZ/MobileUse/issues/115) 的三个阶段。设备入口见[日志套件](../../e2e/README.md#设备日志)。平台对照方法沿用[Logcat 实验](https://github.com/MimicHunterZ/MobileUse/blob/8b28ec56a8288e5c7a67871b10ad900fc0af57e1/docs/research/android-logcat-parity.md)和[模拟器实验](https://github.com/MimicHunterZ/MobileUse/blob/8b28ec56a8288e5c7a67871b10ad900fc0af57e1/docs/research/log-supplement.md)。

## 历史查询

2026-12-27，macOS，Node.js 24.21.0。两端使用未链接 SDK 的应用，启动时以 Login、Auth 打印带 PID 的样本。独立平台工具先确认样本，进程退出后用同一组 CLI 条件与 Code Mode 回调验证。两个标签与 error 组合仅命中多行错误，JSONL 还原内部换行，回查最近 1ms 结果为空。

| 环境 | 证据 |
|---|---|
| Android API 24、37 | 用 `logcat -d -v raw` 核对主进程、`:worker` 和启动崩溃。启动异常保留在 crash 缓冲区，正文含完整 AndroidRuntime 堆栈。能按进程筛选 system_server。API 24 的 date 不支持毫秒格式，改读 AlarmManager 的 nowRTC。 |
| iOS 16.0、26.5 模拟器 | 用 `log show` 按 PID 和子系统核对。多个应用的可执行文件都叫 Host，按安装路径识别应用。将子系统名传给 `--app` 查无结果，进程筛选可读 SpringBoard。 |
| Flutter Android、iOS | 在 Debug 示例中通过原生求值写入唯一标识，分别由 Logcat、统一日志和 CLI 读回相同正文及 PID。 |

iOS 16 上同一进程历史的两次独立 `log show` 查询都返回 66 行。进程名和 PID 同时交给系统时耗时 18.55s，仅传 PID 时为 0.61s。现在指定 PID 时由系统先筛 PID，守护进程再核对其他字段。仅指定应用时，先按 `/<应用目录>.app/<可执行文件>` 后缀筛选，再核对映像归属。

### 跨帧与管道

在专用 API 37 模拟器上用 shell 的 `log -p w -t Stream115` 写入 3,400 条带批次标识、递增编号和 960 个 U+0001 的消息。用 `logcat -d -v raw -s Stream115:W` 按标识筛选作为对照。执行 `mobileuse logs --tag Stream115 --text "$id" --timeout 60s` 并重定向，得到 20,351,290 字节。逐行解析的 3,400 条 message 与对照顺序及内容完全一致，管道接 `rg -c` 结果相同。接 `head -n 1` 时上下游正常退出。

iOS 26.5 模拟器执行 `mobileuse logs --since 20m --timeout 3m`，管道逐行解析 96,522 条 oslog，共 36,503,493 字节。两次输出总量均超过单帧容量，实际数量取决于系统留存。

## 实时监听

同一批测试设备。Android 用同锁点击无 SDK 应用，iOS 模拟器用同锁 HOME 触发应用进入后台。独立的 Logcat 与 `log show` 均确认回调，CLI 只返回就绪后的匹配记录。Android 还从 Code Mode 的 `onReady` 发送点击，`onRecord` 收到回调即返回 false。Flutter 双宿主的原生样本同时在实时流和历史查询中命中。

- 持续输出与无匹配两种情况下，设置 4s 均按原期限返回 TIMEOUT。另在 iOS 模拟器的历史查询中保持管道打开且不读，2s 到期退出。历史查询无匹配时，下游关闭也会停止扫描。管道中断时，正在写的最后一条记录可能不完整。
- 两个 Android 版本与两版 iOS 模拟器上分别执行 SIGTERM、停止读取并关闭管道、主动解锁。对照执行前和结束后的进程列表，Android 的 `logcat -B -T 1` 和模拟器的两路 `log stream` 均回到测试前状态。
- Flutter iOS 重装后，`log show` 中相同二进制的路径仍指向旧安装目录。独立查询确认 Runner 的 arm64 UUID 与记录的 processImageUUID 一致。按当前路径优先、旧路径补充核对映像 UUID 和应用内可执行文件路径后，同包重装复测通过。映像匹配多个已安装应用时省略无法确定的归属。

## Android 启动采集

API 24、37 的独立应用均在 Logcat 就绪后启动。系统可按包名解析测试应用的 Launcher Activity，API 37 直接把包名传给 `am start` 时仍会报无法解析。改为把系统返回的组件交给 `am start -n`，不要求 Activity 已显示。CLI 收到同一进程的首批 Login 记录及后续点击，与独立 Logcat 一致。再请求启动返回 DEVICE_BUSY，停止监听后原 PID 保持不变。在就绪回调中取消，应用保持未运行。

在应用的 files 目录设置一次性崩溃标记后执行同一命令。启动阶段抛出的异常与 crash 缓冲区正文一致，包含完整调用栈。未依赖 SDK 连接或应用成功显示。

## iOS 模拟器启动采集

在 iOS 16.0 和 26.5 上使用未接入 SDK 的 Console 应用。启动时用相同 PID 标识四条样本，分别来自 Logger 的 Login、Auth 类别、Swift `print` 和标准错误。两个标准流都有开发机接收时间，没有线程、库或日志级别。Flutter iOS 在应用内调用 Dart 的 `stdout.writeln` 和 `stderr.writeln`，从同一命令收到两个不同来源的唯一标识。

| 场景 | 独立核对 |
|---|---|
| 已运行和并发启动 | 已运行时返回 DEVICE_BUSY。在 Code Mode 的就绪回调中先用 simctl 启动并指定 stderr 文件，MobileUse 报告相同 PID，文件中仍有该进程的启动标识。 |
| 长行和单路关闭 | 12,000 组中文与表情符号逐字匹配。3,000,000 个 U+0001 经 JSON 转义后超过 16 MiB，CLI 仍输出一条记录。stderr 关闭时交付无换行末行，stdout 继续可读。 |
| 终端排空 | 分别取消、解锁、关闭管道和等待超时。每次均通过 HOME 触发应用回调，用独立文件读回两个 `write` 的结果，均为 6 字节，原 PID 仍在。应用退出后转发进程数恢复到启动前。 |

## 安装包

用 `scripts/npm-pack.ts` 构建本地 tarball，执行 `scripts/npm-check.ts` 离线安装检查。安装包中控制台辅助程序可执行，最低 macOS 版本为 15.6。用安装后的 CLI 在 API 37 和 iOS 26.5 上启动独立应用，按完整设备和进程目标回查，再用 Code Mode 读取相同的 Auth 多行错误。独立分发的手册通过校验，与包内 Markdown 文件一致。
