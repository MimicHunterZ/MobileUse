# Android Studio Logcat 与 MobileUse 的日志范围和过滤

**同一组六种场景，Android 设备查询从 20 条增加到 60 条，SDK 会话仍只关联确认后的 20 条。** API 24 与 37 的结果一致。调整前，未选应用、独立进程和启动日志在订阅启动时或写入缓存前被排除。改动复用原有二进制 logcat 解码器。

2026-12-26 对照 [Android Studio Logcat 文档](https://developer.android.com/studio/debug/logcat)、AOSP `mirror-goog-studio-main` 的 [IDE 5d24345e](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/) 与 [进程监视器 f0073e3e](https://android.googlesource.com/platform/tools/base/+/f0073e3e9c3013e2d5163ed0ca24ef2c3b006b9a/process-monitor/)，以及 MobileUse `0027bba` 加本地双 FIFO 改动。2026-12-27 在同一工作区按下面的步骤复测。变更后的行为见 [ADR 0024](../adr/0024-device-logs.md) 和[设备回归](../../e2e/README.md#设备日志)。

## 实现后复测

- **设备范围。** 在独立的只读模拟器中安装同样四个 Debug 变体。每台的 60 条正文均与独立 `logcat -d -v raw` 一致。`package:mine` 指定 A 时返回 30 条，单独按 C 的包名和 `process:worker` 各返回 10 条。只有确认就绪后 A、B 的两组带 `sessionId`。已有[设备实验](log-capture.md#同设备双流)观察到同一 PID 对应不同 UID，历史包名只供筛选。
- **启动崩溃。** 调用 `am start` 后按异常正文与 `is:crash & is:stacktrace & package:mine` 等待，实时查询和换锁后的首次查询都命中同一条异常，与 crash 缓冲区正文一致。API 24 下等待 Activity 显示的 `am start -W` 会超时，崩溃用例直接核对异常日志。
- **断连重连。** 在专用测试模拟器中用 `adb -s <serial> reconnect` 更换 transport。两版系统都能从同一把锁中回查清空后保留的记录和重连期间的新记录，各出现一次，清空前的消息没有重新出现。
- **连续输出。** API 37 的 Demo 通过 `eval` 连续写入 3,000 条编号消息，每五条中有一条 WARN。CLI 与独立 logcat 正文逐条相同，按 `level:WARN` 和标签正则筛出 600 条，与导出的 JSON Lines 逐条一致。本次按操作游标过滤耗时 49 ms，扫描整窗过滤耗时 73 ms，导出耗时 60 ms。均为单次观测。
- **标记被过滤。** 临时将 `log.tag.MobileUseProbe` 设为 WARN，独立 logcat 可读到普通 ERROR，设备 INFO 标记不可见。API 24、37 修复前同锁查询与恢复 INFO 后的重试都超时。修复后两端均能返回 ERROR 和 `unconfirmed`，清空返回 `TIMEOUT`，恢复 INFO 后重新查询返回 `active` 且样本只保留一份。
- **离线清空。** 在 API 24 首次订阅前重连 adb，确认 `devices` 已报告设备离线时清空。修复前命令成功，重连后原日志重现。修复后清空返回 `DISCONNECTED`，原窗口仍保留。
- **回放开销。** 在 API 37 同一实例上，约 5.9 万条历史记录包含 36 个已退出的应用 PID，分布在 80 个 64 KiB 数据块中。使用相同的 `--scope all` 和无匹配标签做冷查询，逐批刷新进程表时耗时 2,167 ms，首次回放复用快照后耗时 307 ms。两个数字均为单次观测。标记超时后启动 `:logs`，在未恢复 INFO 时已能按进程名查到输入回调。

实现取舍见 [ADR 0024](../adr/0024-device-logs.md)。CLI 通过 `--project-apps` 补充 Studio 从项目模型中取得的包名列表。正则使用 JavaScript 语法。解析失败会返回 `INVALID_ARGS`，便于 Agent 修正表达式。

## 设备和本机插件对照

**已复现。** API 24 和 API 37 模拟器上的结果一致。每个场景输出 10 条有独立标识的日志，MobileUse 通过同一把锁下的 `logs --scope all` 查询。另行核对启动标记、系统输出和崩溃栈。

| 顺序与场景 | Studio 缓存（无过滤） | 调整前 CLI | 调整后 CLI |
|---|---:|---:|---:|
| A 接入 SDK，在加锁前启动并输出 | 10 | 0 | 10 |
| 申请锁，确认 A 的 `logs --mark` 返回 `active`，A 再次输出 | 10 | 10 | 10 |
| B 已接入，`apps` 已能枚举，尚未选定 | 10 | 0 | 10 |
| C 未接入 SDK | 10 | 0 | 10 |
| A 的 `:worker` 独立进程，和主进程共用 UID，未选定 | 10 | 0 | 10 |
| 选定 B，确认就绪后再次输出 | 10 | 10 | 10 |

调整前，选定 B 后重新查询仍找不到 B 先前的 10 条。直接用 `--app` 查询 C 返回 `NOT_FOUND`。A 的 `attachBaseContext`、`Application.onCreate` 和首次 Activity 日志在设备缓冲区中可查，当时的订阅错过了这些内容。

另一个接入 SDK 的应用在 `Application.onCreate()` 记录标记后抛出 `IllegalStateException("MUCheck early failure")`。两台模拟器对应的 Studio 过滤器均能用 `is:crash` 和 `is:stacktrace` 找到这条 `AndroidRuntime` 记录。调整前的 MobileUse 能查到相关系统活动，`--scope all` 按异常正文查询返回空。

### 对照方法

临时应用使用当前 MobileUse Android SDK 的源码副本。`dev.mobileuse.parity` 的四个 Debug 变体 `.target`、`.second`、`.plain` 和 `.crash` 分别作为 A、B、C 和启动失败应用。A 另有 `:worker` Activity。先启动 A，申请设备锁，用 `apps` 枚举进程，按上表顺序以 `am start -W` 触发正常 Activity。每组使用独立前缀，按编号核对命中集合。相同包的后续启动通过 `onNewIntent` 输出。

- **Studio 侧**使用本机 Android Studio 2026.2.1（`AI-262.9437.185.2621.16467767`）的插件与 JBR 25，在无界面的 IntelliJ Core 环境调用实际收集器、`MessageBacklog(1048576)` 和 `LogcatFilterParser`。API 24 用 `logcat -v long -v epoch -d` 和 `LogcatMessageAssembler`，API 37 用 `logcat --proto -d` 和 `LogcatProtoShellCollector`。`-d` 用于在读完设备现有日志后结束命令。进程名分别用实测 PID 对照表和空表两组输入。实验验证收集、保留与匹配，未操作图形界面。
- **MobileUse 侧**通过真实 CLI、守护进程、调试应用和 adb 取数。另将 `logcat -B -b main -b system -b crash -d` 的原始字节交给[现有解码器](../../packages/mobileuse-daemon/src/logs/platform/android.ts)。两个系统版本均解析出 60 条样本和一条启动异常。API 24 一条无关的 `auditd` 记录报告 UTF-8 异常。API 37 加上 `-T 1` 再读快照时只得末尾一条，未命中样本。去掉 `-T 1` 可恢复初始回放，仍需处理[写入前的来源过滤](../../packages/mobileuse-daemon/src/logs/device-logs.ts)和[就绪条件](../../packages/mobileuse-daemon/src/logs/window.ts)。

### 进程和包名

- A 主进程与 `:worker` 的 PID 不同、UID 相同。向 Studio 提供进程对照表，并将 A 设为唯一项目包时，`package:mine` 返回 A 的 30 条。没有进程表时，API 24 文本路径命中 0 条，API 37 在进程存活时命中主进程的 20 条，`process:worker` 另命中 10 条。进程停止后再抓 API 37 的同一批历史，60 条仍在，名称变为 `pid-<PID>`。
- 对已退出的启动失败应用，API 37 未提供进程表时，按显式包名筛选未命中崩溃。将该包设为项目包后，`package:mine` 通过异常正文找到了记录。
- API 37 用 `cmd package list packages -U` 可取得已安装应用的 UID。API 24 的 `cmd package` 与 `pm` 均拒绝 `-U`，本次可从 `dumpsys package packages` 读到 `userId`。当前安装信息可帮助解释日志，历史事件的 SDK 会话身份仍需单独核实。

### 过滤条件对照

只看 A 确认后的 10 条。每条正文以 `MUCheck`、组标识与编号开头。Studio 关闭区分大小写，`age` 的对照时钟固定在最后一条消息后 3 秒。同一查询在两台模拟器上的命中编号相同。改动后的组合查询与大小写切换结果也在两台模拟器上复核，其余过滤条件由[查询回归用例](../../packages/mobileuse-daemon/src/logs/window.test.ts)覆盖。

| 编号 | 级别 | 标签 | 正文末尾 |
|---|---|---|---|
| 01 | E | Login | timeout |
| 02 | E | Network | failed 503 |
| 03 | E | Login | cancelled |
| 04 | E | Network | CANCELLED |
| 05 | W | Network | failed 503 |
| 06 | E | NetworkSync | Timeout |
| 07 | E | Cache | timeout |
| 08 | D | Login | timed out |
| 09 | E | login | TOKEN |
| 10 | I | ParityEnd | complete |

| Studio 查询 | 命中编号 | 调整前的 CLI 对照 |
|---|---|---|
| `tag:Network` | 02、04、05、06 | `--tag Network` 返回 02、04、05，与 `tag=:Network` 在本组相同 |
| `tag:Login` | 01、03、08、09 | `--tag Login` 返回 01、03、08 |
| `message:timeout` | 01、06、07 | `--text timeout` 返回 01、07 |
| `level:ERROR` | 01、02、03、04、06、07、09 | `--level error` 一致 |
| `tag:Login tag:Network level:ERROR -message:cancelled` | 01、02、06、09 | 重复 `--tag` 返回 `INVALID_ARGS`，没有排除选项 |
| `tag~:"^(Login\|Network)$" level:ERROR -message:cancelled` | 01、02、09 | `--tag` 按普通字符串匹配，无法表达这一组条件 |

完整组合 `age:5m & level:ERROR & (tag:Login | tag:Network) & -message:cancelled` 命中 01、02、06、09。开启区分大小写后改为 01、02、04、06。`tag=:` 或带首尾锚点的正则要求整个标签匹配，是否区分大小写仍由开关决定。

另测无字段多词查询，`MUCheck timeout` 命中 01、06、07，`"MUCheck timeout"` 未命中，因为两词之间还有组标识与编号。

## 调整前的采集和淘汰源码分析

| 场景 | Android Studio | MobileUse |
|---|---|---|
| 首次打开 | [面板](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/LogcatMainPanel.kt#909)按设备开启订阅，[默认参数](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/devices/Device.kt#181)为持续读取、`maxHistoryEntries = Int.MAX_VALUE`。先读 [logd 尚保留的历史](https://android.googlesource.com/platform/system/logging/+/bcac7c30d88a3773a7c0bc9f5617a23a886331fd/logd/LogReader.cpp#196)，再接收新记录 | [首次选定 SDK 应用](../architecture/device-logs.md#采集和就绪)才启动订阅。单独执行 [`logs --scope all`](../../packages/mobileuse-daemon/src/logs/device-logs.ts) 不会启动采集 |
| 设备命令 | [API 36 起](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/service/LogcatServiceImpl.kt#48)默认 `logcat --proto`，见[功能开关](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/studio-flags/flags/resources/feature_flags.txt#114)。文本路径为 `logcat -v long`，API 24 起加 `-v epoch`。[面板取流](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/testSrc/com/android/tools/idea/logcat/service/LogcatServiceImplTest.kt#110)不传 `--pid`、`-b` 或 `-T` | [`logcat -B -b main -b system -b crash -T 1`](../../packages/mobileuse-daemon/src/logs/platform/android.ts) 只回放[最近一条](https://android.googlesource.com/platform/system/logging/+/bcac7c30d88a3773a7c0bc9f5617a23a886331fd/logcat/logcat.cpp#439)再跟随。应用在读回自身[探测标记](../../packages/mobileuse-daemon/src/logs/probe.ts)后才保留，系统在订阅首次确认后才[开始保留](../../packages/mobileuse-daemon/src/logs/window.ts) |
| 换应用 | [新面板](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/settings/AndroidLogcatSettings.kt#25)在 Android 项目默认使用 `package:mine`，可清空或换成其他包名，重查[已有缓存](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/LogcatMainPanel.kt#691) | [`--scope all`](../../packages/mobileuse-daemon/src/logs/device-logs.ts) 合并同一锁下已选应用和[已核实的系统服务](../../packages/mobileuse-daemon/src/logs/platform/android.ts)。其他来源只增加 `unclassified`。选中 B 后仍可查 A，B 在选中前的日志无法回查 |

设备缓冲区范围还取决于系统版本和构建类型。[AOSP `system/logging` bcac7c30](https://android.googlesource.com/platform/system/logging/+/bcac7c30d88a3773a7c0bc9f5617a23a886331fd/logcat/logcat.cpp#914) 省略 `-b` 时请求 `main/system/crash/kernel`，显式 `-b default` [只选前三个](https://android.googlesource.com/platform/system/logging/+/bcac7c30d88a3773a7c0bc9f5617a23a886331fd/logcat/logcat.cpp#826)。[`kernel` 面向 userdebug 和 eng 构建](https://android.googlesource.com/platform/system/logging/+/bcac7c30d88a3773a7c0bc9f5617a23a886331fd/logcat/logcat.cpp#373)。

**进程归属。** [进程监视器](https://android.googlesource.com/platform/tools/base/+/f0073e3e9c3013e2d5163ed0ca24ef2c3b006b9a/process-monitor/src/main/com/android/processmonitor/common/ProcessEvent.kt#25)缺少应用 ID 时，以进程名首个 `:` 前的部分推测包名。若监视器查不到 PID，[Protobuf 路径](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/service/LogcatProtoShellCollector.kt#170)用记录所带的进程名，缺失时用 `pid-<PID>`。[文本路径](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/message/LogcatHeaderParser.kt#89)使用相同占位名，PID 0 标为 `kernel`。两条路径都保留记录，查不到应用 ID 时以进程名填充该字段。另有 [IDE 生成的项目进程启停提示](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/service/ProjectAppMonitor.kt#34)，这类提示[绕过查询条件](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilter.kt#48)。面板会排除设置中忽略的标签、应用及标签以 `studio.` 开头的记录。

**淘汰。** 面板将各来源[先写入同一缓存](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/LogcatMainPanel.kt#618)，再由 [MessageProcessor](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/messages/MessageProcessor.kt#88) 过滤。被过滤掉的 B 应用日志也会使 A 应用的旧日志被淘汰。[MessageBacklog](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/messages/MessageBacklog.kt#54) 按正文 UTF-16 码元数从最旧记录开始淘汰，[默认容量](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/settings/AndroidLogcatSettings.kt#25)为 1,048,576。[显示区](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/messages/DocumentAppender.kt#48)另按格式化文本长度裁剪。MobileUse 的[应用和系统 FIFO](../../packages/mobileuse-daemon/src/logs/buffer.ts) 分别按整条 JSON 的 UTF-8 字节数淘汰，[默认容量](../../protocol/schema/logs.ts)为 16 MiB 和 4 MiB。

## 过滤规则的源码分析

MobileUse 的 [CLI](../../packages/cli/src/definitions/logs.ts) 与[守护进程](../../packages/mobileuse-daemon/src/logs/query.ts)取条件交集。`--tag` 全等、`--text` 查正文子串，均区分大小写。`--level` 设置下限，`--since` 按守护进程接收时间回看。`--app` 选择会话。

| Logcat 查询 | 该版面板的匹配规则 |
|---|---|
| `tag:Net`、`tag=:Net`、`-process~:worker$` | [`tag/package/process/message/line`](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/parser/LogcatFilter.flex#86) 均支持[包含、全等、正则查找及其否定](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilter.kt#148)。[大小写开关](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/FilterTextField.kt#175)同时影响三种匹配。`tag:Net` 可匹配 `NetClient`，`tag=:Net` 只匹配整个标签 |
| `tag:Net tag:DB -tag:Noise level:WARN` | [顶层正向同字段条件取并集](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilterParser.kt#411)，与否定项、其他字段取交集。此例要求标签含 Net 或 DB、排除 Noise，且至少 WARN。显式 `&` 优先于 `\|`，可用[括号分组](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/parser/LogcatFilter.bnf#70) |
| `foo bar`、`line:foo` | [整行](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatMessageWrapper.kt#51)含时间、PID、TID、标签、应用 ID、级别和正文。[官方文档](https://developer.android.com/studio/debug/logcat)将连续无字段词视作短语，[该版默认解析](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilterParser.kt#70)将两词[分别匹配后取交集](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/testSrc/com/android/tools/idea/logcat/filters/LogcatFilterParserTest.kt#300)，`foo x bar` 也能命中。短语可写 `"foo bar"`。[解析出错](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilterParser.kt#92)时按整段原文查整行 |
| `package:mine` | [项目模型](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/project-system/src/com/android/tools/idea/projectsystem/ProjectApplicationIdsProviderImpl.kt#35)提供项目内所有应用 ID。记录的[应用名等于项目 ID，或级别至少 ERROR 且正文包含项目 ID](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilter.kt#282)。因此其他进程提及本包的错误也会出现。`package:mine package:other` [取交集](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilterParser.kt#411) |
| `age:5m`、`level:ERROR`、`is:error` | [时间条件](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilter.kt#228)比较主机当前时间与设备事件时间，支持整数加 `s/m/h/d`。延迟十分钟才收到的消息不匹配 `age:5m`，却能命中 `--since 5m`。`level:ERROR` 包括 [ASSERT](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/message/LogLevel.kt#25)，[`is:error`](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilterParser.kt#62)只取 ERROR |
| `is:crash`、`is:stacktrace` | [崩溃规则](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilter.kt#318)匹配 `ERROR/AndroidRuntime` 且正文以 `FATAL EXCEPTION` 开头，或 `ASSERT/DEBUG`、`ASSERT/libc`。[栈规则](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilter.kt#338)在单条正文中查找 `\n\s*at .+\(.+\)\n`，不限制级别。`is:error` 按级别分组，`is:firebase` 按标签分组。崩溃与堆栈[两项并列时取并集](https://android.googlesource.com/platform/tools/adt/idea/+/5d24345ed171fc96b128153a9eab80f4ef7013d9/logcat/src/com/android/tools/idea/logcat/filters/LogcatFilterParser.kt#419) |
