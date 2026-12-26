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

默认查看一个应用进程。`--after` 优先沿用游标绑定的目标，原进程退出后仍可查。要查看另一进程在同一位置之后的记录，显式传 `--app`。省略游标时可用 `MOBILEUSE_APP` 选择已保留的应用。遇到 `AMBIGUOUS`，从候选中选取 `<appId>:<pid>`。同一 PID 重连出多个会话时，按 `sessionId` 选择 `error.data.apps` 中的 `after`，再用 `--after` 查询对应会话。

`--scope system` 只看可辨认的系统服务，`--scope all` 按接收顺序合并系统服务和本锁已选应用。两种范围和 `--clear` 都忽略 `MOBILEUSE_APP`。用 `source`、`pid`、应用的 `appId` 与 `sessionId` 区分来源及重连。Android 可查看 `tag`、`uid` 和 `buffer`，iOS 模拟器可查看 `subsystem`、`category` 和 `path`。

Flutter 使用 Android 或 iOS 宿主的日志通道。只收集平台日志中能识别来源的记录。应用私有文件、普通 Swift 标准输出和仅出现在 Dart VM Service 的事件需从对应渠道另查。

## 分页与持续读取

`hasMore=true` 时把 `endCursor` 传给下一次 `--after`，保留原筛选条件。空页的游标也可能前进。用 `--since` 划定起点时只在首次查询传入，后续直接从游标续读。切换筛选条件或来源范围时，从原游标重新查询，避免跳过已扫描但当时未命中的记录。

单条记录超过 RPC 帧容量时会返回 `UNSUPPORTED`，并在 `error.data.sequence` 标明该条记录。确认可跳过这一条后，将 `error.data.resumeCursor` 传给 `--after` 继续查询。

`--wait` 到期且仍无匹配时返回空页。`--follow` 在追到末尾后继续等待，每轮按 `--wait` 指定的时长等待，省略时采用 `--timeout` 的时长。默认每个 JSON 信封占一行。跟随期间可在另一个终端使用同一把锁操作应用。按 Ctrl-C 终止跟随。采集终止时会输出最后一页。锁到期时返回 `LOCK_REQUIRED`，重新申请锁并确认采集后再跟随。

```sh
mobileuse logs --after "$CURSOR" --follow --level warn
```

## 覆盖与清理

查看 `sources` 中各来源的 `state` 和 `reason`。`idle` 表示尚未采集，`starting` 表示等待确认，`active` 表示通道可用，`disconnected` 表示已断开，`unavailable` 表示采集不可用。发生断连时，按 `reason` 区分应用会话结束和设备断开，检查相应连接后再确认采集。

`sources[].lastSequence` 记录该来源在本锁当前日志窗口内曾保留的最后一条记录序号。尚无记录时为 `0`，清空后重新计算。这个序号包含筛选范围以外的记录，续读时请使用 `endCursor`。

`--mark` 返回 `active` 只确认目标应用的探测标记已经到达。系统来源要等收到第一条可归属的系统日志，才从 `starting` 变为 `active`。`--scope all` 的 `data.state` 表示采集流状态，判断特定应用或系统是否就绪时请检查 `data.sources`。

通道就绪后仍可能有记录丢失。查看 `gaps` 判断查询范围内的已知缺口，采集恢复后仍能查到历史缺口。`evicted` 表示记录因容量被淘汰，`unconfirmed` 表示尚未确认目标通道，`disconnected` 表示期间发生断连，`loss` 表示采集发现丢失。`resumeCursor` 可作为该来源的续读位置。保留其他来源的有效记录。没有匹配时，结合缺口和来源状态判断可观察范围。

需要留存时，先用 [logs export](logs-export.md) 导出。`mobileuse logs --clear` 清空本锁所有应用与系统的内存记录，保留当前订阅和设备系统日志。解锁、锁到期和守护进程结束也会释放全部内存记录。

旧游标触发 `STALE_REF` 时查看 `error.data.reason`。`cleared` 表示本锁的日志已清空，改用清空后返回的 `data.endCursor` 或重新取游标。`lock_changed` 表示游标属于另一把锁，请核对当前锁并重新确认目标通道。
