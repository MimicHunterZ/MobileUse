## 使用场景与示例

比较各端的 RPC 协议号。使用正式发布包时，更新协议号较小的一端。切换源码构建时，即使协议号相同，也应先停止旧守护进程，再使用同一提交构建的 CLI 和 SDK。

- 只有 SDK 落后时，更新目标应用的 SDK，重新构建并启动 Debug 应用。无需停止 `mobileuse-daemon`。
- 只有 CLI 落后时，更新本地工具包。如果运行中的 `mobileuse-daemon` 已匹配，无需重启。
- 运行中的 `mobileuse-daemon` 落后时，先确认同一 `MOBILEUSE_HOME` 下其他任务已结束，用与它匹配的 CLI 执行以下命令。

```bash
mobileuse daemon stop
mobileuse daemon status
```

## 结果判断与异常处理

`stopping=true` 表示已接受请求，进程可能仍在退出。用 `daemon status` 复查，等到 `running=false`。若停止时已离线，无需再次请求。

停止后，如果本地工具包也落后，先更新工具包。用 `mobileuse devices` 启动随包安装的 `mobileuse-daemon`，重新申请设备锁。用 `mobileuse apps` 确认目标进程已连接，重新查询节点引用和对象句柄。
