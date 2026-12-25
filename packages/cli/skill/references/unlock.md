## 示例

只释放本次任务申请的锁。已通过 `MOBILEUSE_LOCK` 保存锁标识时可执行以下命令。

```bash
mobileuse unlock --lock "${MOBILEUSE_LOCK:?}" && unset MOBILEUSE_LOCK
```

## 结果判断与异常处理

核对 `released`、设备和锁标识。出现 `LOCK_REQUIRED` 时用 `mobileuse locks` 检查锁是否已经过期或释放，出现 `INVALID_ARGS` 时核对设备与锁是否一致。

仅在决定中断当前持有者时执行 `mobileuse unlock --force -d "${MOBILEUSE_DEVICE:?}"`。强制解锁按执行时该设备的持有者处理，可能取消其他任务的输入、源码定位或求值等待。已发出的界面采集仍可继续，已提交的输入或写入可能已经生效，接手前重新检查状态。目标设备没有有效锁时返回 `NOT_FOUND`。
