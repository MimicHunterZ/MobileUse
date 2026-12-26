## 示例

在已选设备上申请新锁。下例使用 Bash 和 jq，成功后在当前 shell 中保存锁标识。

```bash
lock_id=$(mobileuse lock --ttl 5m --note "检查登录流程" | jq -er '.data.lockId | select(length > 0)') &&
  export MOBILEUSE_LOCK="$lock_id"
```

## 日志容量

需要调整本次锁的[日志](logs.md)保留范围时，在申请时指定容量，例如 `mobileuse lock --log-buffer 32MiB --system-log-buffer 8MiB`。选项优先于对应环境变量。所有应用共享一个缓冲区，系统另用一个。两端未选应用的输出和 Android 设备历史同样占用容量。各自容量用尽时，最早收到的记录先被淘汰。一个应用大量输出时，其他应用的旧日志也可能被淘汰。普通采集保存在内存中，解锁或到期后释放。

## 结果判断与异常处理

确认申请成功后再执行持锁命令。遇到 `DEVICE_BUSY` 时从 `error.data` 核对设备、备注和剩余时间，等原持有者释放或到期。遇到 `AMBIGUOUS` 或 `NOT_FOUND` 时运行 `mobileuse devices`，重新确认设备。
