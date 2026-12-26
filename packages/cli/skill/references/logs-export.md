## 示例

在持锁期间把最近五分钟内仍可读的应用和系统记录保存到当前目录。要只导出特定操作后的记录，可改用 `--after` 配合输入回执中的 `logs.cursor`。

```sh
mobileuse logs export --scope all --since 5m --output debug.jsonl
```

每行对应 [logs](logs.md) 的一条 `entries` 记录。多行消息在 JSON 字符串中转义。命令成功后核对 `data.written` 和 `data.gaps`。`complete=true` 表示已写完固定结束位置之前可读取的记录，开始时已有的缺口仍需单独核对。导出时按首个响应固定结束位置和各来源的 `lastSequence`。执行期间新到达的记录可从 `data.endCursor` 另行导出。若只有新增记录被淘汰，本次导出仍会完成。

## 失败处理

从扫描首批记录开始，尚未读取的记录被淘汰会触发 `STALE_REF`。首批扫描失败时不会创建文件。

导出中断、锁失效、写入失败或收到取消信号时，查看 `error.code`、`error.message` 和 `error.data` 中的 `complete=false`、`output` 与 `written`。如已发现缺口，`error.data.gaps` 会列出受影响的来源和恢复位置。部分文件可能保留，按完整行数核对。已有文件保持原样。修正问题后使用新路径重新导出。
