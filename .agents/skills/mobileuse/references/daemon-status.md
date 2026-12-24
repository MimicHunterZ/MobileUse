# daemon status

查看守护进程的运行状态、版本和连接统计。

## 用法

```text
muse daemon status
```

## 使用条件与约束

仅连接当前 MUSE_HOME 下已有的守护进程。未连接时由 CLI 返回本地结果，退出码为 0。

## 输出

成功时返回 JSON。

未连接时 `data` 为 `{"running":false}`。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.running` | `boolean` | 必有 | 是否已连接运行中的守护进程 |
| `data.version` | `string` | 已连接 | 正在运行的 mused 版本 |
| `data.protocol` | `integer` | 已连接 | RPC 协议版本 |
| `data.pid` | `integer` | 已连接 | 守护进程的进程号 |
| `data.uptimeMs` | `integer` | 已连接 | 运行时长（毫秒） |
| `data.devices` | `integer` | 已连接 | 已发现的设备数 |
| `data.apps` | `integer` | 已连接 | 已连接的应用进程数 |
| `data.locks` | `integer` | 已连接 | 有效设备锁数量 |

## 示例

```bash
muse --version
muse daemon status
```

## 结果判断与异常处理

`--version` 在本地返回 `data.cli`、随包安装的 `data.daemon` 和 `data.protocol`。对照运行中的 `data.version` 和 `data.protocol` 排查升级问题。`meta.schema` 标识 CLI 输出格式，独立于 RPC 协议版本。

`running=false` 时检查 `MUSE_HOME`（默认 `~/.mobileuse`），后续 `muse devices` 可按需启动进程。若握手返回 `PROTOCOL_MISMATCH`，按 [daemon stop](daemon-stop.md) 的步骤更新。确认当前应用时用 `muse apps` 主动扫描。
