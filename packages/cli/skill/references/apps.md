## 示例

在新启动应用或切换进程后重新扫描。以下示例假定已选设备，按实际输出替换应用标识和 PID。

```bash
mobileuse apps -d "$MOBILEUSE_DEVICE"
export MOBILEUSE_APP=com.example.demo:4242
```

## 结果判断与异常处理

检查 `target` 所属设备与锁绑定的设备一致。只有省略应用选择器时才会自动选择唯一的已连接进程。指定 `--app` 或 `MOBILEUSE_APP` 时，`<deviceId>/` 缺少应用标识，会返回 `NOT_FOUND`。

多个进程同名时，使用返回的完整 `target` 或 `<appId>:<pid>`。找不到进程时检查 Debug 应用与 SDK 连接，按[设备、应用与锁](errors.md#设备应用与锁)重新确认目标。

只有协议不兼容的进程时，`mobileuse apps` 返回 `PROTOCOL_MISMATCH`，冲突详情在 `error.data.protocolMismatches`。同时发现可用进程时，命令成功，`data.apps` 列出可用进程，`data.protocolMismatches` 列出冲突。对照 `sdkProtocol` 和 `mobileuseDaemonProtocol`，按[升级步骤](daemon-stop.md)更新落后的一端后再扫描。
