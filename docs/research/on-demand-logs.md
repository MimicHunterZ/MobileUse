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
