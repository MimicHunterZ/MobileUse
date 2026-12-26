# 应用和系统日志

[设备锁](../../GLOSSARY.md#设备与命令)决定谁能访问保留记录，[SDK 会话](../../GLOSSARY.md#应用会话)决定哪些记录可以计入操作摘要。守护进程只在内存中保留平台日志。使用方法见 [logs](../../.agents/skills/mobileuse/references/logs.md) 和 [logs export](../../.agents/skills/mobileuse/references/logs-export.md)，取舍见 [ADR 0024](../adr/0024-device-logs.md)。

## 采集和就绪

[DeviceLogs](../../packages/mobileuse-daemon/src/logs/device-logs.ts) 归一把锁所有。申请锁、枚举应用和发送未关联应用的设备输入都不启动日志进程。首次执行界面查询、源码定位、求值或绑定应用的输入时，复用命令已选定的进程，异步开启一条设备订阅。也可先用 `logs --mark` 确认通道。一次普通查询选中尚无历史的应用时会开始采集，按游标查历史无需重新发现原进程。

两端的 `--scope all` 和 `--scope system` 均可直接开启订阅，无需先选定应用。Android 首次清空也会启动采集。守护进程用设备自带的 `log` 写入一次性标记，随后在同一条 adb shell 命令中持续运行 `logcat -B`。首次读取包括设备尚未淘汰的加锁前历史。首次设备查询和导出在 `--timeout` 内等待读回该标记再扫描缓存。超时时返回已有记录和 `unconfirmed`，后续请求在同一订阅内补发标记。只有扫描后没有匹配项时才使用 `--wait` 的额外时间。清空需要确认历史边界，失败时原游标仍有效。设备标记与 SDK 探测分别确认历史读取进度和目标应用的输出路径。

```mermaid
sequenceDiagram
    participant C as mobileuse
    participant D as mobileuse-daemon
    participant S as Debug SDK
    participant L as 平台日志
    C->>D: logs --mark
    D->>D: 核对锁和目标会话
    opt 当前目标尚未就绪
        D->>L: 启动或复用订阅，核实进程
        D->>S: logs.probe，携带一次性 UUID
        S->>L: 以原生接口写入标记
        L-->>D: 读回同一进程的当前 UUID
        D->>D: 确认就绪，剔除标记
    end
    D-->>C: 状态与当前位置
    C->>D: logs --after，等待匹配
    C->>D: 绑定应用的输入
    D->>D: 复核后记录位置，再发送输入
    par 输入回执
        D-->>C: 发送结果、可用的界面和日志摘要
    and 日志查询
        L-->>D: 应用或系统记录
        D-->>C: 匹配记录、游标和已知缺口
    end
```

[LogProbe](../../packages/mobileuse-daemon/src/logs/probe.ts) 通过握手后的连接发送[单向事件](../../protocol/schema/session.ts)。Android 使用专用标签的 `Log.i`，iOS 模拟器使用专用 subsystem 和 category 的默认级 `os_log`，公开内容只有 UUID。Flutter 使用原生宿主。判定依据是当前订阅读回了身份、来源和标识均匹配的记录。连接成功、命令启动、过滤提示和传输完成只说明各自阶段的进度。

同一目标的并发确认共用探测，超时前退避重试，每次更换 UUID。普通命令选定应用后，后台确认持续到探测成功、失败或超时。取消 `--mark` 只结束该请求的等待。标记在进入缓存前剔除，普通标签下的 UUID 可正常查询。已就绪时直接返回当前位置。连接、锁或订阅更换后重新确认，清空内存保留仍有效的确认结果。

## iOS 控制台启动

[设备订阅](../../packages/mobileuse-daemon/src/logs/platform/ios.ts)通过两个互补的 `log stream` 谓词接收模拟器实时统一日志。安装目录下的进程单独读取，其余进程和丢失事件从另一路读取，减少高流量系统进程对应用启动记录的影响。两个进程共享来源校验和读取窗口，任一路退出都会关闭另一条。[启动控制台](../../packages/mobileuse-daemon/src/logs/platform/ios-console.ts)另取标准流，终端由应用启动时确定。两路输出共用设备锁下的日志窗口，标准流的归属由实际启动的 PID、应用标识和当前已确认会话决定。已在运行的应用保留原控制台。

```mermaid
sequenceDiagram
    participant C as mobileuse
    participant D as mobileuse-daemon
    participant L as 统一日志
    participant T as mobileuse-console
    participant A as 模拟器应用
    C->>D: logs --launch
    D->>L: 启动或复用两路 log stream
    L-->>D: 两路均有输出，至少收到一条有效日志
    D->>D: 保存游标，核对目标尚未运行
    D->>T: 分配两个伪终端
    T-->>D: stdout 和 stderr 的终端路径
    D->>D: 复核原订阅仍在运行
    D->>A: simctl launch 指定两路终端
    A-->>D: 由 simctl 返回 PID
    D->>D: 核对进程的标准流指向本次终端
    D-->>C: 启动前游标、应用标识和 PID
    par 统一日志
        A->>L: Logger 或 NSLog
        L->>D: 进程、库、类别和消息
    and 标准流
        A->>T: 标准输出或标准错误
        T->>D: 分别转发两路字节
    end
    C->>D: unlock
    D->>T: 关闭控制管道
    T->>T: 只排空终端，应用关闭终端后退出
```

提交启动前若订阅已中断，返回 `DISCONNECTED`。启动后，守护进程用 `lsof` 核对返回 PID 的标准流。若进程仍有标准流，且均未指向本次分配的终端，返回 `DEVICE_BUSY` 和实际 PID。短命进程已关闭两个标准流时仍保留启动回执和已接收的消息。

进程归类依据解码后的记录，与两条订阅的划分独立。每次显式启动使用一个[原生转发进程](../../packages/mobileuse-daemon/native/console.c)。标准流按 UTF-8 换行解码，某一路关闭时交付该路末行。单行超过本锁应用容量时报告 `loss`，清空重置未完成的行。标准流缺少原始时间和线程号，使用主机收到该行时的时间，不推断线程或调用库。统一日志保留设备元数据。两个通道可独立延迟，同一业务消息经多路输出时各自保留。

统一日志中断后可以重新订阅，已启动应用的标准流仍由原锁持有。设备断开、解锁、到期或守护进程退出后，转发程序关闭与守护进程的管道，不再回传或积累消息。直接关闭伪终端会让应用后续写入返回 `EIO`，因此只排空仍在使用的读端，直至应用关闭两路输出。详见[对照实验](../research/log-supplement.md#ios-控制台验收)。

## 来源与覆盖

| 来源 | 订阅与归属 |
|---|---|
| [Android](../../packages/mobileuse-daemon/src/logs/platform/android.ts) | 按设备 transport 读取二进制 logcat 默认缓冲区，保留 PID、TID、UID、标签、原始时间与缓冲区。通过进程表和安装信息补充进程名和包名。SDK 会话另行核对 PID、UID、读取身份前后的进程启动时间与探测标记 |
| [iOS 模拟器](../../packages/mobileuse-daemon/src/logs/platform/ios.ts) | 按 UDID 读取统一日志 NDJSON。核对应用安装目录、PID 和可执行路径，动态库日志按主进程归属，`library` 来自 `senderImagePath`。按运行时目录和 CoreSimulator 服务路径识别系统进程。保留平台的丢失事件作为缺口 |
| Flutter | 读取宿主写入平台的日志，iOS 还可通过显式启动读取 Dart 标准流。独立 Dart VM Service 事件和应用内部文件不经过这里 |

Android 按用户内的 UID 区分系统进程和应用。应用身份缺失时仍保留正文，以 `pid-<PID>` 表示未知进程。安装信息只有在 UID 对应唯一包名时才用于推断，进程名可提供额外线索。先按 PID 和 UID 核对已选应用，未命中时仍按系统 UID 分流。初始历史复用进程表快照。读到设备标记或等待超时后，遇到新应用进程再按批刷新。查询失败时保留上一次有效快照，下一批重试，来源保留异常原因直到刷新成功。日志与解码缺口按到达顺序发布。`sources` 中不带 `sessionId` 的应用来源汇总未选应用、子进程、历史记录和探测前的输出，`unclassified` 统计无法识别应用归属的记录。

SDK 会话只关联有效探测标记之后核实过的记录。iOS 模拟器在两路订阅均有输出、且至少收到一条有效日志后确认统一日志可读。收到可识别的系统服务输出后，系统来源才会进入 `active`。启动日志与未选应用的记录均可在 `--scope all` 中查询。合并结果的顶层状态描述平台订阅，`sources` 分别给出各来源的状态。平台本身可能隐藏、延迟或丢弃消息，只有可检测的缺口会出现在结果中。

同一把锁选中 B 后仍采集在线 A 的日志。SDK 断开时撤销进程跟踪，仍可查询原会话留在缓冲区中的记录和断连信息。设备离线、移除、失去授权或 Android transport 变更会终止旧订阅，按设备断开标注原因。新会话经重新选择和核实后才用于操作摘要。同一应用的多个历史进程可用 PID 区分，同一 PID 下的不同会话可使用歧义结果中的游标。平台流退出后仍可回查，下一次选定目标、显式确认或查询设备日志时重新订阅。Android 从上次收到的设备时间继续，跳过已读边界。

## 读取和回收

[LogWindow](../../packages/mobileuse-daemon/src/logs/window.ts) 按接收顺序推进位置，Android 的 `age:` 按设备事件时间过滤，`--since` 按接收时间过滤。游标关联本次窗口、位置和可选的原会话，不含锁凭据。[输入执行](../../packages/mobileuse-daemon/src/input/input-execution.ts)在发送前取游标，回执统计此后到生成回执时收到的目标警告和错误。未确认、断连或跨过缺口时给出原因。Android 拖动需要等待辅助进程就绪，异步复核通过后、首次提交前会刷新游标。业务回调可能晚于回执，读取匹配日志时可继续等待。

[日志缓存](../../packages/mobileuse-daemon/src/logs/buffer.ts)按完整记录序列化后的 UTF-8 字节数计算容量。所有应用共享一个 FIFO，系统服务独占另一个。每个缓冲区按接收顺序淘汰最旧的记录，查询时再按会话和筛选条件取出保留的记录。单条记录超出对应容量时报告 `loss`。内存块、索引、半帧、在途查询与进程运行时还会占用额外内存。容量选项和默认值见 [lock](../../.agents/skills/mobileuse/references/lock.md)。

[过滤表达式](../../packages/mobileuse-daemon/src/logs/filter.ts)按设备平台选择 Logcat 或 Xcode 字段，每次请求解析一次。普通查询、等待、跟随与导出共用匹配条件。过滤结果不改变日志的会话归属。

[分页查询](../../packages/mobileuse-daemon/src/logs/query.ts)每次扫描开始时固定来源、状态和结束位置。每页按实际 RPC 封包预算返回完整记录，没有匹配时也将 `endCursor` 推进到已扫描位置。记录无法单独装入一帧时，报告序号及跳过该条的游标。

每个缓冲区只保存最后一条被淘汰记录的序号和接收时间。查询起点早于该序号时，返回仍可读取的记录并提示 `evicted`。若指定 `--since`，只提示接收时间在回查范围内的淘汰记录。每页每个缓冲区最多提示一次。通过 RPC 指定旧的 `until` 续读时，`resumeCursor` 可能晚于该页结束位置。未确认、断连和采集丢失等缺口仍按来源记录。

等待期间，已检查且未命中的记录被淘汰时不新增提示。首次扫描没有匹配时，`--wait` 开始计时，最长受本次 RPC 剩余时间约束。每次唤醒都从上次结束的位置继续，保留已有缺口。若等待期间的扫描因排队而跨过截止时间，守护进程会在 RPC 时限内最后检查一次新增记录。

导出固定首次扫描的结束位置，逐页写入新文件。CLI 为同一导出的各页传递同一开始时间 `exportAt`，固定 `age:` 的参照时间。扫描时若未读记录即将被淘汰，守护进程会先按导出条件判断是否命中。命中时返回 `STALE_REF`。若另一缓冲区先填满本页，已排除的记录可能位于本页末尾之后。导出响应通过内部字段 `filteredThrough` 传递各缓冲区已排除到的位置。若新增的元数据使匹配记录移到下一页，守护进程会重新核对该记录是否仍在缓冲区，已淘汰时同样返回 `STALE_REF`。

翻页时，CLI 根据首个响应中各来源的 `lastSequence`、已扫描或已排除的位置和最新淘汰位置判断是否漏读。两次请求之间若有未检查的记录被淘汰，且可能在导出范围内，则返回 `STALE_REF`。常规查询、采集和清理都不写出平台日志文件。

按游标续读时，优先在保留记录中按序号定位短区间。日志写入按批次唤醒等待者。[查询响应](../../packages/mobileuse-daemon/src/logs/delivery.ts)按本次锁内可返回的记录字节和元数据估算在途开销，复用一帧 RPC 的容量调度并发读取。空查询不占用写入额度，带记录的响应在写完或取消时归还额度。

查询在[设备队列外等待](../adr/0014-device-lock-and-command-execution.md#设备锁与执行顺序)。启动与清空进入设备队列。设备断开时，等待结束并返回 `disconnected`。首次请求校验并续锁，跟随和导出的内部续页只校验原锁。取消请求会解除等待。清空重置保留内容并递增代次，旧游标报告 `cleared`。换锁更换窗口标识，其他锁的游标报告 `lock_changed`。锁失效后立即停止查询。按[设备队列的调度规则](../architecture.md#4-设备锁与命令调度)，自然到期时已出队的启动或清空命令仍能返回结果，随后关闭订阅和终端管道并释放缓存。主动解锁会取消仍在等待的命令。[日志子进程](../../packages/mobileuse-daemon/src/logs/platform/log-watch.ts)通过 IPC 感知父进程退出，负责终止平台命令。iOS 启动期间会等到信号可转发时再停止模拟器内的日志进程。
