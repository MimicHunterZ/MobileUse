# devices

列出已发现的设备及各自的锁状态。

## 用法

```text
muse devices
```

## 使用条件与约束

无需设备锁或应用连接。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.devices` | `object[]` | 必有 | 全部已发现的设备 |
| `data.devices[].id` | `string` | 必有 | 设备标识，可传给 --device |
| `data.devices[].platform` | `android \| ios` | 必有 | 设备平台 |
| `data.devices[].model` | `string` | 必有 | 设备型号 |
| `data.devices[].osVersion` | `string` | 必有 | 系统版本 |
| `data.devices[].state` | `online \| offline \| unauthorized` | 必有 | 设备连接状态 |
| `data.devices[].lock` | `object \| null` | 必有 | 有效设备锁，无锁时为 null |
| `data.devices[].lock.lockId` | `string` | `lock` 非空 | 设备锁标识 |
| `data.devices[].lock.deviceId` | `string` | `lock` 非空 | 锁绑定的设备 |
| `data.devices[].lock.note` | `string` | `lock` 非空 | 申请时的备注 |
| `data.devices[].lock.since` | `string` | `lock` 非空 | 申请时间（ISO 8601） |
| `data.devices[].lock.expiresIn` | `string` | `lock` 非空 | 剩余有效时长 |

## 示例

```bash
muse devices --pretty
```

## 结果判断与异常处理

从 `state=online` 的设备中按型号和标识确认目标，把 `id` 设为 `MUSE_DEVICE`。遇到 `offline` 或 `unauthorized` 时先恢复设备连接或完成调试授权。没有目标时检查 Android 的 adb 连接，或确认 iOS 模拟器已启动。

若 `lock` 非空，先核对持有者和本次任务的锁标识。查看应用进程用 [apps](apps.md)。
