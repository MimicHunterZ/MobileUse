# logs

查询应用和系统日志，确认采集就绪或清空本锁的内存记录。

## 用法

```text
mobileuse logs [--after <cursor>] [--since <duration>] [--scope app|system|all] [--level verbose|debug|info|warn|error|fatal] [--tag <tag>] [--text <text>] [--filter <query>] [--match-case] [--project-apps <ids>] [--mark] [--launch <bundle-id>] [--wait <duration>] [--follow] [--clear]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `--after <cursor>` | 从该位置之后开始读取（同一把锁下有效的日志游标） | — |
| `--since <duration>` | 按守护进程接收时间回看最近一段（正整数，后接单位 `ms`、`s`、`m`、`h`） | — |
| `--scope app\|system\|all` | 选择来源（目标会话、系统或全部记录。all 包含未绑定会话的应用输出） | app |
| `--level verbose\|debug\|info\|warn\|error\|fatal` | 只返回达到该级别的日志（按列表从低至高） | — |
| `--tag <tag>` | 全等匹配（Android 标签或 iOS category） | — |
| `--text <text>` | 筛选日志正文（区分大小写的子串） | — |
| `--filter <query>` | 按当前设备的控制台条件筛选记录（Android Studio Logcat 或 Xcode 控制台表达式，默认忽略大小写） | — |
| `--match-case` | 让 --filter 区分大小写 | 关闭 |
| `--project-apps <ids>` | 为 Android 的 package:mine 提供项目应用列表（逗号分隔的项目应用 ID） | — |
| `--mark` | 确认目标应用日志通道，返回当前位置 | 关闭 |
| `--launch <bundle-id>` | 开启设备日志后启动应用，同时读取标准输出和标准错误（已安装且尚未启动的 iOS 模拟器应用） | — |
| `--wait <duration>` | 到达末尾且无匹配时，等待首条匹配（正整数，后接单位 `ms`、`s`、`m`、`h`） | — |
| `--follow` | 持续读取并按页输出 JSON 信封 | 关闭 |
| `--clear` | 清空本锁全部来源，原游标失效 | 关闭 |

## 使用条件与约束

持有设备锁。查询已保留的日志无需应用在线。

多个筛选条件取交集。--scope system 和 --scope all 不能与 --app 同用。--match-case 和 --project-apps 需要 --filter。

--mark、--clear、--launch 互斥，均不能与筛选、--wait 或 --follow 同用。只有 --mark 可同时指定 --app。

--wait 额外延长单次请求时限，与 --timeout 的和需在单次 RPC 超时范围内。--follow 只在首次请求时续锁，后续等待与分页均不续锁。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.deviceId` | `string` | 必有 | 设备标识 |
| `data.launched` | `object` | 可选 | 仅 --launch 成功时返回，endCursor 位于启动前 |
| `data.launched.appId` | `string` | 必有 | 已启动的应用标识 |
| `data.launched.pid` | `integer` | 必有 | 该次启动的进程号 |
| `data.state` | `idle \| starting \| active \| disconnected \| unavailable` | 必有 | 所选来源的采集状态，scope all 返回整条采集流的状态 |
| `data.entries` | `object[]` | 必有 | 按接收顺序排列的匹配记录，无匹配时为空 |
| `data.endCursor` | `string` | 必有 | 本页已扫描到的位置，传给 --after 续读。--mark 返回此处的游标 |
| `data.until` | `string` | 必有 | 本次读取的结束位置，导出时固定此位置 |
| `data.hasMore` | `boolean` | 必有 | 该结束位置之前还有记录待扫描 |
| `data.sources` | `object[]` | 必有 | 各来源的状态和原因 |
| `data.gaps` | `object[]` | 必有 | 采集缺口、缓冲区淘汰提示和对应的恢复位置 |
| `data.unclassified` | `integer` | 必有 | 无法确认应用归属的记录数 |

## Android 设备历史和过滤

首次执行 `--scope all` 或 `--scope system` 时，守护进程先读取设备仍保留的 logcat 历史，再持续接收。历史可以早于加锁时间。应用尚未启动、已退出或没有接入 SDK 时，用 `--scope all` 查询。查看冷启动和崩溃时，先按标签或异常查找，再按包名或 PID 缩小范围。

```sh
mobileuse logs --scope all --filter 'age:5m & level:ERROR & (tag:Login | tag:Network) & -message:cancelled'
mobileuse logs --scope all --filter 'package=:com.example.app process:worker'
mobileuse logs --scope all --filter 'is:crash | is:stacktrace'
mobileuse logs --scope all --project-apps com.example.app,com.example.test --filter 'package:mine level:WARN'
```

查询、`--follow` 和 [导出](logs-export.md) 使用相同的 `--filter`。Code Mode 示例为 `mobileuse.logs({ scope: "all", filter: "tag:Login", matchCase: true })`。

| 条件                                                            | 行为                                                                                                                            |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `tag:`、`package:`、`process:`、`message:`、`line:`             | 默认忽略大小写、按包含匹配。用 `--match-case` 区分大小写。无字段词查整行，短语用双引号包围                                      |
| `tag=:Login`、`tag~:"^(Login\|Network)$"`、`-message:cancelled` | 全等、正则查找、排除。正则使用 JavaScript 语法，含空格、括号或逻辑符时给值加引号                                                |
| `tag:Login tag:Network level:WARN`                              | 同字段的普通正向条件取并集，其余条件取交集。显式 `&` 优先于 `\|`，可用括号分组                                                  |
| `level:ERROR`、`is:error`                                       | 前者包含 ERROR 和 ASSERT，后者只匹配 ERROR。ASSERT 对应返回值 `fatal`                                                           |
| `age:5m`                                                        | 以开发机时钟回看设备事件时间，支持 s、m、h、d。`--since` 按接收时间回看，刚回放的旧记录也可能命中                               |
| `is:crash`、`is:stacktrace`                                     | 匹配 AndroidRuntime 和原生崩溃特征，或查找单条消息内的 Java 栈帧                                                                |
| `package:mine`                                                  | 用 `--project-apps` 提供逗号分隔的项目包名。匹配这些应用及正文中包含项目包名的 ERROR、ASSERT 记录。Code Mode 使用 `projectApps` |

`is:error` 和 `level:WARN` 属于级别条件，`is:crash` 和 `is:stacktrace` 属于事件条件。例如 `is:error is:crash` 只匹配 ERROR 级崩溃。`package:mine` 只在正向包含匹配时表示项目，`-package:mine` 排除名称中含 `mine` 的包。包名缺失时 `package:` 也可匹配 `process` 显示名，结果保留原始归属。

`--filter` 仅在所选范围内生效，和 `--tag`、`--text`、`--level` 取交集。原有 `--tag` 为区分大小写的全等匹配，`--text` 为区分大小写的正文子串。表达式无效或 `package:mine` 缺少项目列表时返回 `INVALID_ARGS`。

## iOS 模拟器与 Xcode 控制台

持锁后用 `--scope all` 或 `--scope system` 开启实时统一日志。要查看启动过程，先确认 `data.state` 为 `active`，再从 Xcode 启动应用。可直接查看未接入 SDK 的应用。订阅不会补读历史，同名可执行文件用 PID 区分。

```sh
mobileuse logs --scope all --filter 'type:error type:fault'
mobileuse logs --scope all --filter 'subsystem:com.example category:Network -cancelled'
mobileuse logs --scope all --filter 'process=:Host library:Checkout message:"request failed"'
```

| 条件                                                                 | 选择的记录                                                                                   |
| -------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `type:debug`、`type:info`、`type:notice`、`type:error`、`type:fault` | 精确匹配控制台类型。`notice` 包括原生 `Default` 和 `Release`，`--level` 仍按跨平台级别设下限 |
| `type:stdio`                                                         | 标准流。用 `category:stdout` 或 `category:stderr` 区分，返回值的 `stdio` 字段保留来源        |
| `process:`、`library:`                                               | 分别匹配进程名和实际写日志的库名。动态库的输出仍归入主进程                                   |
| `pid:1234`、`tid:0x2a`                                               | 按十进制或十六进制精确匹配进程或线程标识                                                     |
| `subsystem:`、`category:`、`message:`                                | 按子系统、类别或正文筛选。无字段词只查正文，`--tag` 精确匹配类别                             |

用 `--filter` 表达 Xcode 的显示与隐藏条件。文本默认按子串匹配，`--match-case` 区分大小写。用 `=:` 全等匹配、`~:` 搜索 JavaScript 正则，前缀 `-` 排除命中项。`-cancelled` 与 `-message:cancelled` 都排除正文包含 `cancelled` 的记录。同字段的普通正向条件取并集，其他条件取交集。可用 `&`、`|` 和括号明确组合关系。

### 读取 Swift 标准输出和标准错误

应用尚未运行时，执行以下命令。将 `BUNDLE_ID` 设为已安装应用的标识。命令会实际启动应用，返回启动前的位置和新 PID。即使尚未连接 SDK，也能按设备范围查询。

```sh
START=$(mobileuse logs --launch "$BUNDLE_ID")
PID=$(printf '%s' "$START" | jq -r '.data.launched.pid')
CURSOR=$(printf '%s' "$START" | jq -r '.data.endCursor')
mobileuse logs --scope all --after "$CURSOR" --filter "pid:$PID type:stdio"
```

`--launch` 通过两个独立终端读取 `print`、`debugPrint`、`FileHandle` 和写入标准流的框架输出。标准流按换行分条，末尾片段在流关闭时提交。只有统一日志携带的库、线程和设备时间才可直接还原。终端记录使用开发机接收时间。同一条 `NSLog` 可能同时出现在统一日志和 stderr，使用 `-type:stdio` 可只保留统一日志。

应用已运行或准备期间被其他工具先行启动时，`DEVICE_BUSY` 会给出实际 PID。可以继续查统一日志。若改从 Xcode 启动，支持标准流转发的运行环境可在 Run Scheme 设置 [`IDELogRedirectionPolicy=stdioToOSLog`](https://developer.apple.com/documentation/xcode-release-notes/xcode-15-release-notes)。配置在下次启动时生效，已输出的普通标准流无法回查。用已知打印内容检查 `type:stdio` 是否有结果。

解锁会停采并清空本锁记录，应用继续运行。若锁在启动过程中自然到期，已开始的命令仍会返回 PID，原游标随旧锁失效。新锁可重新订阅统一日志。已运行应用的终端沿用启动时的绑定，不能在新锁中重新挂接。

## 从一次操作回查

先把 `MOBILEUSE_LOCK` 设为本次任务的设备锁，按需设置 `MOBILEUSE_APP`。仅申请锁、执行 `apps` 或发送未绑定应用的设备输入都不会启动采集。首次选定应用执行界面查询、定位、求值或输入会异步启动采集。需要观察第一次操作时，先执行 `--mark`。

```sh
mobileuse logs --mark
```

确认 `data.state` 为 `active` 后再操作。将 `data.endCursor` 或后续输入回执的 `data.logs.cursor` 设为 `CURSOR`。在 Android Demo 的按键示例中提交输入后，可按 `TapCase` 查找该次回调。保留原游标，再从同一位置核对系统记录。

```sh
mobileuse logs --after "$CURSOR" --tag TapCase --text "call submit:" --wait 3s
mobileuse logs --after "$CURSOR" --scope system
mobileuse logs --since 30s --level warn --scope all
```

按接收顺序检查 `entries`。`sequence` 是本锁内的接收顺序，`receivedAt` 是开发机接收时间，`deviceTime` 保留平台时间。传输可能延迟，时间相邻的记录需结合业务值判断。`message` 保留多行正文，`level` 供跨平台筛选，`nativeLevel` 保留原生级别。

## 选择来源

默认查看一个已确认的 SDK 会话。`--after` 优先沿用游标绑定的目标，原进程退出后仍可查。要查看另一进程在同一位置之后的记录，显式传 `--app`。省略游标时可用 `MOBILEUSE_APP` 选择已保留的应用。遇到 `AMBIGUOUS`，从候选中选取 `<appId>:<pid>`。同一 PID 重连出多个会话时，按 `sessionId` 选择 `error.data.apps` 中的 `after`，再用 `--after` 查询对应会话。

`--scope system` 查看系统记录，`--scope all` 按接收顺序合并应用和系统记录。两种范围、`--launch` 和 `--clear` 都忽略 `MOBILEUSE_APP`。`source: "app"` 记录没有 `sessionId` 时表示未绑定 SDK 会话，包括探测前的启动记录。Android 根据 PID、UID 和包名信息补充 `process` 和 `appId`。无法还原包名时仍可按标签或正文查询。用 `line:1234-` 搜索包含 PID 的整行，再核对结果的 `pid`。

Flutter 复用宿主通道。在 iOS 上用 `--launch` 启动时，还能查看 Dart 写入 stdout 和 stderr 的内容。应用私有文件和仅出现在 Dart VM Service 的事件需从对应渠道另查。

## 分页与持续读取

`hasMore=true` 时把 `endCursor` 传给下一次 `--after`，保留原筛选条件。空页的游标也可能前进。用 `--since` 划定起点时只在首次查询传入，后续直接从游标续读。切换筛选条件或来源范围时，从原游标重新查询，避免跳过已扫描但当时未命中的记录。

单条记录超过 RPC 帧容量时会返回 `UNSUPPORTED`，并在 `error.data.sequence` 标明该条记录。确认可跳过这一条后，将 `error.data.resumeCursor` 传给 `--after` 继续查询。

Android 与 iOS 模拟器都可以用 `--scope all --follow` 持续查看设备输出。

首次扫描没有匹配结果时，`--wait` 开始计时。到期仍无匹配时返回空页。`--follow` 在追到末尾后继续等待，每轮按 `--wait` 指定的时长等待，省略时采用 `--timeout` 的时长。默认每个 JSON 信封占一行。按 Ctrl-C 终止跟随。采集终止时会输出最后一页。锁到期时返回 `LOCK_REQUIRED`，重新申请锁并确认采集后再跟随。

```sh
mobileuse logs --after "$CURSOR" --follow --level warn
```

## 覆盖与清理

查看 `sources` 中各来源的 `state` 和 `reason`。`idle` 表示尚未采集，`starting` 表示等待确认，`active` 表示通道可用，`disconnected` 表示已断开，`unavailable` 表示采集不可用。发生断连时，按 `reason` 区分应用会话结束和设备断开，检查相应连接后再确认采集。

`sources[].lastSequence` 记录该来源在本锁当前日志窗口内曾保留的最后一条记录序号。尚无记录时为 `0`，清空后重新计算。这个序号包含筛选范围以外的记录，续读时请使用 `endCursor`。

`--mark` 返回 `active` 表示目标应用的探测标记已经到达。`--scope all` 的 `data.state` 表示整条订阅的状态。`sources` 中没有 `sessionId` 的应用来源汇总未绑定会话的记录。iOS 模拟器需收到首条可识别的系统服务记录，系统来源才进入 `active`。

Android 设备查询返回 `starting` 和 `unconfirmed` 时，当前结果可能只含部分历史。核对设备是否允许 `MobileUseProbe` 输出 INFO，使用原锁重试。进程表查询失败时查看 `sources[].reason`，恢复前可先按标签或正文查找。

没有匹配时，先核对 `gaps` 和来源状态。`unconfirmed` 表示尚未确认目标通道，`disconnected` 表示期间发生断连，`loss` 表示采集发现丢失。采集恢复后仍能查到这些缺口。

`evicted` 表示[缓冲区](lock.md)已淘汰旧记录，查询结果可能不完整。仍可使用 `entries` 中的记录。单应用查询中，`evicted` 的 `sessionId` 指定续读目标，被淘汰的记录可能来自其他应用。用 `--after` 传入 `resumeCursor` 可从该缓冲区的淘汰位置续读，查询系统记录时保留 `--scope system`。`--scope all` 下，应用和系统的淘汰提示都省略 `sessionId`。合并分页时使用 `endCursor`，避免跳过另一个缓冲区中仍可读取的记录。

需要留存时，先用 [logs export](logs-export.md) 导出。`mobileuse logs --clear` 清空本锁所有应用与系统的内存记录，保留当前订阅和设备系统日志。Android 离线或历史读取尚未确认时，清空会失败。原游标继续有效，恢复连接后在同一把锁上重试。解锁、锁到期和守护进程结束也会释放全部内存记录。Android 换锁后首次订阅会重新读取设备仍保留的历史。

旧游标触发 `STALE_REF` 时查看 `error.data.reason`。`cleared` 表示本锁的日志已清空，改用清空后返回的 `data.endCursor` 或重新取游标。`lock_changed` 表示游标属于另一把锁，请核对当前锁并重新确认目标通道。

<!-- Generated by MobileUse: 565ca8cab0563e1191e881ac50a9246cdc7266b4b6309a021d0cf7275d0208e1 -->
