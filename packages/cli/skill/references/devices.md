## 示例

```bash
mobileuse devices --pretty
```

## 结果判断与异常处理

从 `state=online` 的设备中按型号和标识确认目标，把 `id` 设为 `MOBILEUSE_DEVICE`。遇到 `offline` 或 `unauthorized` 时先恢复设备连接或完成调试授权。没有目标时检查 Android 的 adb 连接，或确认 iOS 模拟器已启动。

若 `lock` 非空，先核对持有者和本次任务的锁标识。查看应用进程用 [apps](apps.md)。
