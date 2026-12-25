## 示例

在已选设备上申请新锁。下例使用 Bash 和 jq，成功后在当前 shell 中保存锁标识。

```bash
lock_id=$(mobileuse lock --ttl 5m --note "检查登录流程" | jq -er '.data.lockId | select(length > 0)') &&
  export MOBILEUSE_LOCK="$lock_id"
```

## 结果判断与异常处理

确认申请成功后再执行持锁命令。遇到 `DEVICE_BUSY` 时从 `error.data` 核对设备、备注和剩余时间，等原持有者释放或到期。遇到 `AMBIGUOUS` 或 `NOT_FOUND` 时运行 `mobileuse devices`，重新确认设备。
