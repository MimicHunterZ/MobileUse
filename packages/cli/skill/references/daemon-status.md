## 示例

```bash
mobileuse --version
mobileuse daemon status
```

## 结果判断与异常处理

`--version` 在本地返回 `data.cli`、随包安装的 `data.daemon` 和 `data.protocol`。对照运行中的 `data.version` 和 `data.protocol` 排查升级问题。`meta.schema` 标识 CLI 输出格式，独立于 RPC 协议版本。

`running=false` 时检查 `MOBILEUSE_HOME`（默认 `~/.mobileuse`），后续 `mobileuse devices` 可按需启动进程。若握手返回 `PROTOCOL_MISMATCH`，按 [daemon stop](daemon-stop.md) 的步骤更新。确认当前应用时用 `mobileuse apps` 主动扫描。
