## 示例

在已选设备上申请新锁。下例使用 Bash 和 jq，成功后在当前 shell 中保存锁标识。

```bash
lock_id=$(mobileuse lock --ttl 5m --note "检查登录流程" | jq -er '.data.lockId | select(length > 0)') &&
  export MOBILEUSE_LOCK="$lock_id"
```

## 结果判断与异常处理

确认申请成功后再执行持锁命令。设备已被占用时，`error.data` 包含原锁的备注和剩余时间。按[设备、应用与锁](errors.md#设备应用与锁)核对。
