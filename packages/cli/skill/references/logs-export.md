## 示例

在持锁期间把守护进程最近五分钟收到的应用和系统记录保存到当前目录。要只导出特定操作后的记录，可改用 `--after` 配合输入回执中的 `logs.cursor`。

```sh
mobileuse logs export --scope all --since 5m --output debug.jsonl
```

Android 首次导出会先读设备仍保留的历史。所有页面使用同一导出开始时间计算 `age:`。若返回 `starting` 和 `unconfirmed`，文件仅包含当前可读取的部分，应先确认设备日志通道，再导出到新路径。按设备事件时间筛选时，使用与查询相同的 [Logcat 表达式](logs.md#android-设备历史和过滤)。

```sh
mobileuse logs export --scope all --filter 'age:5m & (is:crash | is:stacktrace)' --output crash.jsonl
```

iOS 使用相同的 [Xcode 控制台条件](logs.md#ios-模拟器与-xcode-控制台)。先用 `logs --launch` 启动需要读取标准流的应用，再用返回的游标和 PID 导出。

```sh
mobileuse logs export --scope all --after "$CURSOR" --filter "pid:$PID type:stdio" --output console.jsonl
```

每行对应 [logs](logs.md) 的一条 `entries` 记录。多行消息在 JSON 字符串中转义。命令成功后核对 `data.written` 和 `data.gaps`。`complete=true` 表示已写完首次扫描结束位置之前的可读记录。若开始时已有 `evicted`，对应缓冲区中更早的记录可能已丢失。执行期间新到达的记录可从 `data.endCursor` 另行导出。若只有新增记录被淘汰，本次导出仍会完成。

## 失败处理

页内扫描时，符合筛选条件的未读记录被淘汰会触发 `STALE_REF`。已确认不符合筛选条件的记录即使在下一页，也不会中断导出。翻页期间若导出范围内的记录在筛选前就被淘汰，无法再核对正文，导出会中断。首批扫描失败时不会创建文件。

导出中断、锁失效、写入失败或收到取消信号时，查看 `error.code`、`error.message` 和 `error.data` 中的 `complete=false`、`output` 与 `written`。如已发现缺口，`error.data.gaps` 会列出受影响的来源和恢复位置。部分文件可能保留，按完整行数核对。已有文件保持原样。修正问题后使用新路径重新导出。
