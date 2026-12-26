# logs

查询应用和系统日志，确认采集就绪或清空本锁的内存记录。

## 用法

```text
mobileuse logs [--after <cursor>] [--since <duration>] [--scope app|system|all] [--level verbose|debug|info|warn|error|fatal] [--tag <tag>] [--text <text>] [--filter <query>] [--match-case] [--project-apps <ids>] [--mark] [--wait <duration>] [--follow] [--clear]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `--after <cursor>` | 从该位置之后开始读取（同一把锁下有效的日志游标） | — |
| `--since <duration>` | 按守护进程接收时间回看最近一段（正整数，后接单位 `ms`、`s`、`m`、`h`） | — |
| `--scope app\|system\|all` | 选择来源（目标会话、系统或全部记录。Android 的 all 包含未接入 SDK 的应用和设备历史） | app |
| `--level verbose\|debug\|info\|warn\|error\|fatal` | 只返回达到该级别的日志（按列表从低至高） | — |
| `--tag <tag>` | 全等匹配（Android 标签或 iOS category） | — |
| `--text <text>` | 筛选日志正文（区分大小写的子串） | — |
| `--filter <query>` | 在所选范围内按 Logcat 语法过滤 Android 日志（Android Studio Logcat 表达式，默认忽略大小写） | — |
| `--match-case` | 让 --filter 区分大小写 | 关闭 |
| `--project-apps <ids>` | 为 --filter 的 package:mine 提供项目应用列表（逗号分隔的项目应用 ID） | — |
| `--mark` | 确认目标应用日志通道，返回当前位置 | 关闭 |
| `--wait <duration>` | 到达末尾且无匹配时，等待首条匹配（正整数，后接单位 `ms`、`s`、`m`、`h`） | — |
| `--follow` | 持续读取并按页输出 JSON 信封 | 关闭 |
| `--clear` | 清空本锁全部来源，原游标失效 | 关闭 |

## 使用条件与约束

持有设备锁。查询已保留的日志无需应用在线。

多个筛选条件取交集。--scope system 和 --scope all 不能与 --app 同用。--match-case 和 --project-apps 需要 --filter。

--mark 和 --clear 互斥，两者均不能与筛选、--wait 或 --follow 同用。--mark 可选应用，--clear 不接受 --app。

--wait 额外延长单次请求时限，与 --timeout 的和需在单次 RPC 超时范围内。--follow 只在首次请求时续锁，后续等待与分页均不续锁。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.deviceId` | `string` | 必有 | 设备标识 |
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

`--scope system` 查看系统记录，`--scope all` 按接收顺序合并应用和系统记录。两种范围和 `--clear` 都忽略 `MOBILEUSE_APP`。Android 的 `source: "app"` 记录没有 `sessionId` 时表示未绑定 SDK 会话，包括探测前的启动记录。守护进程根据 PID、UID 和包名信息补充 `process` 和 `appId`。无法还原包名时仍可按标签或正文查询。用 `line:1234-` 搜索包含 PID 的整行，再核对结果的 `pid`。

iOS 模拟器只收集已选应用和可识别的系统服务，可查看 `subsystem`、`category` 和 `path`。Flutter 沿用宿主的日志通道。应用私有文件、普通 Swift 标准输出和仅出现在 Dart VM Service 的事件需从对应渠道另查。

## 分页与持续读取

`hasMore=true` 时把 `endCursor` 传给下一次 `--after`，保留原筛选条件。空页的游标也可能前进。用 `--since` 划定起点时只在首次查询传入，后续直接从游标续读。切换筛选条件或来源范围时，从原游标重新查询，避免跳过已扫描但当时未命中的记录。

单条记录超过 RPC 帧容量时会返回 `UNSUPPORTED`，并在 `error.data.sequence` 标明该条记录。确认可跳过这一条后，将 `error.data.resumeCursor` 传给 `--after` 继续查询。

Android 可直接用 `--scope all --follow` 查看设备输出。iOS 模拟器上的 `--scope all` 和 `--scope system` 可以在 `idle` 状态等待，同一任务可在另一个终端用原锁执行 `--mark` 启动采集。

首次扫描没有匹配结果时，`--wait` 开始计时。到期仍无匹配时返回空页。`--follow` 在追到末尾后继续等待，每轮按 `--wait` 指定的时长等待，省略时采用 `--timeout` 的时长。默认每个 JSON 信封占一行。按 Ctrl-C 终止跟随。采集终止时会输出最后一页。锁到期时返回 `LOCK_REQUIRED`，重新申请锁并确认采集后再跟随。

```sh
mobileuse logs --after "$CURSOR" --follow --level warn
```

## 覆盖与清理

查看 `sources` 中各来源的 `state` 和 `reason`。`idle` 表示尚未采集，`starting` 表示等待确认，`active` 表示通道可用，`disconnected` 表示已断开，`unavailable` 表示采集不可用。发生断连时，按 `reason` 区分应用会话结束和设备断开，检查相应连接后再确认采集。

`sources[].lastSequence` 记录该来源在本锁当前日志窗口内曾保留的最后一条记录序号。尚无记录时为 `0`，清空后重新计算。这个序号包含筛选范围以外的记录，续读时请使用 `endCursor`。

`--mark` 返回 `active` 表示目标应用的探测标记已经到达。`--scope all` 的 `data.state` 表示整条订阅的状态。Android 的 `sources` 中没有 `sessionId` 的应用来源汇总未绑定会话的记录。iOS 模拟器需收到首条可识别的系统服务记录，系统来源才进入 `active`。

Android 设备查询返回 `starting` 和 `unconfirmed` 时，当前结果可能只含部分历史。核对设备是否允许 `MobileUseProbe` 输出 INFO，使用原锁重试。进程表查询失败时查看 `sources[].reason`，恢复前可先按标签或正文查找。

没有匹配时，先核对 `gaps` 和来源状态。`unconfirmed` 表示尚未确认目标通道，`disconnected` 表示期间发生断连，`loss` 表示采集发现丢失。采集恢复后仍能查到这些缺口。

`evicted` 表示[缓冲区](lock.md)已淘汰旧记录，查询结果可能不完整。仍可使用 `entries` 中的记录。单应用查询中，`evicted` 的 `sessionId` 指定续读目标，被淘汰的记录可能来自其他应用。用 `--after` 传入 `resumeCursor` 可从该缓冲区的淘汰位置续读，查询系统记录时保留 `--scope system`。`--scope all` 下，应用和系统的淘汰提示都省略 `sessionId`。合并分页时使用 `endCursor`，避免跳过另一个缓冲区中仍可读取的记录。

需要留存时，先用 [logs export](logs-export.md) 导出。`mobileuse logs --clear` 清空本锁所有应用与系统的内存记录，保留当前订阅和设备系统日志。Android 离线或历史读取尚未确认时，清空会失败。原游标继续有效，恢复连接后在同一把锁上重试。解锁、锁到期和守护进程结束也会释放全部内存记录。Android 换锁后首次订阅会重新读取设备仍保留的历史。

旧游标触发 `STALE_REF` 时查看 `error.data.reason`。`cleared` 表示本锁的日志已清空，改用清空后返回的 `data.endCursor` 或重新取游标。`lock_changed` 表示游标属于另一把锁，请核对当前锁并重新确认目标通道。

<!-- Generated by MobileUse: e164c4a56aa087ce0122f436288a3dd9c2008d777cc719bb0819bb4c65a1eba8 -->
