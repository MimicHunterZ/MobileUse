# locks

查看全部有效设备锁的备注和剩余时间。

## 用法

```text
muse locks
```

## 使用条件与约束

无需设备锁。查询不会续期。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.locks` | `object[]` | 必有 | 全部有效设备锁 |
| `data.locks[].lockId` | `string` | 必有 | 设备锁标识 |
| `data.locks[].deviceId` | `string` | 必有 | 锁绑定的设备 |
| `data.locks[].note` | `string` | 必有 | 申请时的备注 |
| `data.locks[].since` | `string` | 必有 | 申请时间（ISO 8601） |
| `data.locks[].expiresIn` | `string` | 必有 | 剩余有效时长 |

## 示例

```bash
muse locks --pretty
```

## 结果判断与异常处理

申请锁遇到 `DEVICE_BUSY` 时按 `deviceId` 查看备注、申请时间和剩余时长。只复用本次任务取得的锁。其他任务可能继续操作并续期，等待后再次检查。

原锁已不在列表时，核对守护进程是否重启、锁是否已到期或被释放，再按需申请新锁。
