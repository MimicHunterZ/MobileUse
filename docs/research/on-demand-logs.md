# 按需设备日志验收

同一分支通过真实 CLI 和独立平台工具核对 [#115](https://github.com/MimicHunterZ/MobileUse/issues/115) 的三个阶段。设备入口见[日志套件](../../e2e/README.md#设备日志)。平台对照方法沿用[Logcat 实验](https://github.com/MimicHunterZ/MobileUse/blob/8b28ec56a8288e5c7a67871b10ad900fc0af57e1/docs/research/android-logcat-parity.md)和[模拟器实验](https://github.com/MimicHunterZ/MobileUse/blob/8b28ec56a8288e5c7a67871b10ad900fc0af57e1/docs/research/log-supplement.md)。

## 历史查询

2026-12-27，macOS，Node.js 24.21.0。两端使用未链接 SDK 的应用，启动时以 Login、Auth 打印带 PID 的样本。独立平台工具先确认样本，进程退出后用同一组 CLI 条件与 Code Mode 回调验证。两个标签与 error 组合仅命中多行错误，JSONL 还原内部换行，回查最近 1ms 结果为空。

| 环境 | 证据 |
|---|---|
| Android API 24、37 | 用 `logcat -d -v raw` 核对主进程、`:worker` 和启动崩溃。启动异常保留在 crash 缓冲区，正文含完整 AndroidRuntime 堆栈。能按进程筛选 system_server。API 24 的 date 不支持毫秒格式，改读 AlarmManager 的 nowRTC。 |
| iOS 16.0、26.5 模拟器 | 用 `log show` 按 PID 和子系统核对。多个应用的可执行文件都叫 Host，按安装路径识别应用。将子系统名传给 --app 查无结果，进程筛选可读 SpringBoard。 |
| Flutter Android、iOS | 在 Debug 示例中通过原生求值写入唯一标识，分别由 Logcat、统一日志和 CLI 读回相同正文及 PID。 |

### 跨帧与管道

在专用 API 37 模拟器上用 shell 的 `log -p w -t Stream115` 写入 3,400 条带批次标识、递增编号和 960 个 U+0001 的消息。用 `logcat -d -v raw -s Stream115:W` 按标识筛选作为对照。执行 `mobileuse logs --tag Stream115 --text "$id" --timeout 60s` 并重定向，得到 20,351,290 字节。逐行解析的 3,400 条 message 与对照顺序及内容完全一致，管道接 `rg -c` 结果相同。接 `head -n 1` 时上下游正常退出。

iOS 26.5 模拟器执行 `mobileuse logs --since 20m --timeout 3m`，管道逐行解析 96,522 条 oslog，共 36,503,493 字节。两次输出总量均超过单帧容量，实际数量取决于系统留存。

## 实时监听

同一批测试设备。Android 用同锁点击无 SDK 应用，iOS 模拟器用同锁 HOME 触发应用进入后台。独立的 Logcat 与 `log show` 均确认回调，CLI 只返回就绪后的匹配记录。Android 还从 Code Mode 的 `onReady` 发送点击，`onRecord` 收到回调即返回 false。Flutter 双宿主的原生样本同时在实时流和历史查询中命中。

- 持续输出与无匹配两种情况下，设置 4s 均按原期限返回 TIMEOUT。另在 iOS 模拟器的历史查询中保持管道打开且不读，2s 到期退出。未完成的末行可能在下游中断时只写出一部分。
- 两个 Android 版本与两版 iOS 模拟器上分别执行 SIGTERM、停止读取并关闭管道、主动解锁。对照执行前和结束后的进程列表，Android 的 `logcat -B -T 1` 和模拟器的两路 `log stream` 均回到测试前状态。
- Flutter iOS 重装后，`log show` 中相同二进制的路径仍指向旧安装目录。独立查询确认 Runner 的 arm64 UUID 与记录的 processImageUUID 一致。按当前路径优先、旧路径补充核对映像 UUID 和进程文件名后，同包重装复测通过。映像匹配多个已安装应用时省略无法确定的归属。

## Android 启动采集

API 24、37 的独立应用均在 Logcat 就绪后启动。系统可按包名解析测试应用的 Launcher Activity，API 37 直接把包名传给 `am start` 时仍会报无法解析。改为把系统返回的组件交给 `am start -n`，不要求 Activity 已显示。CLI 收到同一进程的首批 Login 记录及后续点击，与独立 Logcat 一致。再请求启动返回 DEVICE_BUSY，停止监听后原 PID 保持不变。在就绪回调中取消，应用保持未运行。

在应用的 files 目录设置一次性崩溃标记后执行同一命令。启动阶段抛出的异常与 crash 缓冲区正文一致，包含完整调用栈。未依赖 SDK 连接或应用成功显示。
