# unlock

释放本次任务持有的锁，或按设备强制解锁。

## 用法

```text
muse unlock [--force]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `--force` | 按设备强制解锁，忽略锁标识 | 关闭 |

## 使用条件与约束

普通解锁需要 --lock 或 MUSE_LOCK。若指定设备，必须与锁绑定的设备一致。

--force 按 --device 或 MUSE_DEVICE 选设备，两者都省略时须恰有一台在线设备。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.released` | `boolean` | 必有 | 是否已释放 |
| `data.deviceId` | `string` | 必有 | 解除锁定的设备 |
| `data.lockId` | `string` | 必有 | 实际释放的设备锁 |

## 示例

只释放本次任务申请的锁。已通过 `MUSE_LOCK` 保存锁标识时可执行以下命令。

```bash
muse unlock --lock "${MUSE_LOCK:?}" && unset MUSE_LOCK
```

## 结果判断与异常处理

核对 `released`、设备和锁标识。出现 `LOCK_REQUIRED` 时用 `muse locks` 检查锁是否已经过期或释放，出现 `INVALID_ARGS` 时核对设备与锁是否一致。

仅在决定中断当前持有者时执行 `muse unlock --force -d "${MUSE_DEVICE:?}"`。强制解锁按执行时该设备的持有者处理，可能取消其他任务的输入、源码定位或求值等待。已发出的界面采集仍可继续，已提交的输入或写入可能已经生效，接手前重新检查状态。目标设备没有有效锁时返回 `NOT_FOUND`。
