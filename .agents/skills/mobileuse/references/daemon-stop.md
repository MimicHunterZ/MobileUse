# daemon stop

请求停止守护进程，断开应用会话并释放设备锁。

## 用法

```text
muse daemon stop
```

## 使用条件与约束

仅连接当前 MUSE_HOME 下已有的守护进程。未连接时由 CLI 返回本地结果，退出码为 0。

## 输出

成功时返回 JSON。

未连接时 `data` 为 `{"stopping":false,"running":false}`。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.stopping` | `boolean` | 必有 | 是否已接受停止请求 |
| `data.running` | `boolean` | 未连接 | 未连接到守护进程 |

## 使用场景与示例

升级 RPC 协议前，先确认同一 `MUSE_HOME` 下其他任务已结束。用与运行中守护进程匹配的旧版 CLI 执行以下命令。

```bash
muse daemon stop
muse daemon status
```

## 结果判断与异常处理

`stopping=true` 表示已接受请求，进程可能仍在退出。用 `daemon status` 复查，等到 `running=false`。若停止时已离线，无需再次请求。

同步更新 CLI、守护进程和应用内 SDK，重新构建并启动 Debug 应用。协议不匹配时 SDK 握手也可能被拒绝。重启后用 `muse devices` 启动守护进程，用 `muse apps` 重新选择进程。重新申请设备锁，查询新的节点引用和对象句柄。
