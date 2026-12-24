# lock

为本次任务申请整台设备的独占锁。

## 用法

```text
muse lock [--ttl <duration>] [--note <text>]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `--ttl <duration>` | 锁的有效时长，每次续期重新计时（正整数，后接单位 `ms`、`s`、`m`、`h`） | 由 mused 决定，当前为 `10m` |
| `--note <text>` | 持有者或任务备注（可为空，省略时为空字符串） | — |

## 使用条件与约束

无需连接应用。用 --device 或 MUSE_DEVICE 指定设备，省略时须恰有一台在线设备。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.lockId` | `string` | 必有 | 设备锁标识 |
| `data.deviceId` | `string` | 必有 | 锁绑定的设备 |
| `data.note` | `string` | 必有 | 申请时的备注 |
| `data.since` | `string` | 必有 | 申请时间（ISO 8601） |
| `data.expiresIn` | `string` | 必有 | 剩余有效时长 |

## 示例

在已选设备上申请新锁。下例使用 Bash 和 jq，成功后在当前 shell 中保存锁标识。

```bash
lock_id=$(muse lock --ttl 5m --note "检查登录流程" | jq -er '.data.lockId | select(length > 0)') &&
  export MUSE_LOCK="$lock_id"
```

## 结果判断与异常处理

确认申请成功后再执行持锁命令。遇到 `DEVICE_BUSY` 时从 `error.data` 核对设备、备注和剩余时间，等原持有者释放或到期。遇到 `AMBIGUOUS` 或 `NOT_FOUND` 时运行 `muse devices`，重新确认设备。
