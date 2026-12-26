# 应用和系统日志

[设备锁](../../GLOSSARY.md#设备与命令)决定谁能访问保留记录，[SDK 会话](../../GLOSSARY.md#应用会话)决定应用日志的来源。守护进程只在内存中保留平台日志。使用方法见 [logs](../../.agents/skills/mobileuse/references/logs.md) 和 [logs export](../../.agents/skills/mobileuse/references/logs-export.md)，取舍见 [ADR 0024](../adr/0024-device-logs.md)。

## 采集和就绪

[DeviceLogs](../../packages/mobileuse-daemon/src/logs/device-logs.ts) 归一把锁所有。申请锁、枚举应用和发送未关联应用的设备输入都不启动日志进程。首次执行界面查询、源码定位、求值或绑定应用的输入时，复用命令已选定的进程，异步开启一条设备订阅。也可先用 `logs --mark` 确认通道。一次普通查询选中尚无历史的应用时会开始采集，按游标查历史无需重新发现原进程。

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

同一目标的并发确认共用探测，超时前退避重试，每次更换 UUID。取消一个等待者不影响其他等待者。标记在进入缓存前剔除，普通标签下的 UUID 可正常查询。已就绪时直接返回当前位置。连接、锁或订阅更换后重新确认，清空内存保留仍有效的确认结果。

## 来源与覆盖

| 来源 | 订阅与归属 |
|---|---|
| [Android](../../packages/mobileuse-daemon/src/logs/platform/android.ts) | 按设备 transport 运行二进制 logcat，逐帧读取 main、system 和 crash。核对应用 PID、UID、读取身份前后的进程启动时间和当前会话。系统服务按已识别的服务进程和 UID 区分，同一服务也会写入 main |
| [iOS 模拟器](../../packages/mobileuse-daemon/src/logs/platform/ios.ts) | 按 UDID 读取统一日志 NDJSON。核对应用安装目录、PID 和可执行路径，动态库日志按主进程归属。系统服务按运行时路径识别。保留平台的丢失事件作为缺口 |
| Flutter | 读取 Android 或 iOS 宿主写入平台的日志。独立 Dart VM Service 事件和应用内部文件不经过这里 |

每个应用从该进程的有效标记之后开始保留。系统记录从当前订阅首次确认可读后开始保留，避免 Android 启动时回放旧记录。首次读到可归属的服务记录后，系统来源才从 `starting` 变为 `active`。合并结果的顶层状态描述平台订阅，`sources` 分别给出系统和各应用的状态。无法归属和未选应用的正文不进缓存。平台本身可能隐藏、延迟或丢弃消息，只有可检测的缺口会出现在结果中。

同一把锁选中 B 后仍保留在线 A 的记录。SDK 断开时撤销进程跟踪，保留原会话已收到的记录和断连信息。设备离线、移除、失去授权或 Android transport 变更会终止旧订阅，按设备断开标注原因。新会话经重新选择和核实后才参与采集。同一应用的多个历史进程可用 PID 区分，同一 PID 下的不同会话可使用歧义结果中的游标。平台流退出后仍可回查，下一次选定目标或显式确认时重新订阅。

## 读取和回收

[LogWindow](../../packages/mobileuse-daemon/src/logs/window.ts) 按接收顺序推进位置，设备时间仅作原始证据。游标关联本次窗口、位置和可选的原会话，不含锁凭据。[输入执行](../../packages/mobileuse-daemon/src/input/input-execution.ts)在发送前取游标，回执统计此后到生成回执时收到的目标警告和错误。未确认、断连或跨过缺口时给出原因。Android 拖动需要等待辅助进程就绪，异步复核通过后、首次提交前会刷新游标。业务回调可能晚于回执，读取匹配日志时可继续等待。

[日志缓存](../../packages/mobileuse-daemon/src/logs/buffer.ts)按完整记录序列化后的 UTF-8 字节计费。各应用共享一份容量，系统单独计费。超出应用容量时优先淘汰当前占用最多的应用中最旧的记录。内存块按应用复用，索引、半帧、在途查询与进程运行时还会占用额外内存。单条记录超出对应预算时报告丢失。容量选项见 [lock](../../.agents/skills/mobileuse/references/lock.md)。

[分页查询](../../packages/mobileuse-daemon/src/logs/query.ts)每次扫描开始时固定来源、状态和结束位置。记录和缺口共用这组来源。普通查询按实际页尾报告采集缺口和可续读的位置，并更新这些来源的淘汰位置。`--wait` 唤醒后重新确定扫描范围。每页按实际 RPC 封包预算返回完整记录，没有匹配时也推进到已扫描位置。记录无法单独装入一帧时，报告序号及跳过该条的游标。

导出固定首次扫描的结束位置和各来源的 `lastSequence`。压缩缺口历史时，守护进程以保留记录为界，保留每个来源同类缺口的首尾位置，供后续页查询原结束位置之前的缺口。CLI 根据每页开始时的淘汰位置核对页间是否漏读，逐页写入新文件。页内由守护进程跟踪读取进度。导出范围内尚未读取的记录被淘汰时返回 `STALE_REF`，已读记录被淘汰不影响导出。常规查询、采集和清理都不写出平台日志文件。

按游标续读时，优先在保留记录中按序号定位短区间。日志写入按批次唤醒等待者。[查询响应](../../packages/mobileuse-daemon/src/logs/delivery.ts)按本次锁内可返回的记录字节和元数据估算在途开销，复用一帧 RPC 的容量调度并发读取。空查询不占用写入额度，带记录的响应在写完或取消时归还额度。

查询在设备队列外等待。首次请求校验并续锁，跟随和导出的内部续页只校验原锁。取消请求会解除等待。清空重置保留内容并递增代次，旧游标报告 `cleared`。换锁更换窗口标识，其他锁的游标报告 `lock_changed`。主动解锁、自然到期和守护进程退出会终止订阅并释放缓存，已开始的设备操作沿用[现有调度规则](../architecture.md#4-设备锁与命令调度)。[日志子进程](../../packages/mobileuse-daemon/src/logs/platform/log-watch.ts)通过 IPC 感知父进程退出，负责终止平台命令。iOS 启动期间会等到信号可转发时再停止模拟器内的日志进程。
