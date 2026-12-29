## 使用场景与示例

首次使用 Android 原生 Kotlin 求值、升级 CLI 或收到工具链缺失提示时，在运行 CLI 的同一环境执行安装。首次下载可能耗时，请在申请设备锁前完成。Swift、Dart 和普通设备命令无需这一步。

升级前按[版本与连接](../SKILL.md#版本与连接)核对协议。切换版本时先确认其他任务已结束，用原 CLI [停止旧守护进程](daemon-stop.md)，再同步更新 CLI 和应用 SDK。安装命令不会重启守护进程。

```sh
mobileuse setup android
```

连接 Debug 应用并[取得设备锁](../SKILL.md#设备锁)后，可用 `mobileuse eval --runtime native '42'` 核对结果。在 Flutter Android 宿主也要显式指定 `native`。

## 结果判断与异常处理

- 安装成功后可离线求值。清理外部缓存不会移除已安装的文件。安装不会修改宿主工程，也不会安装 Java 或 Android SDK。
- 成功回执含清理警告时，工具链已可用，无需重装。可按提示检查残留的备份或暂存目录。若安装锁未释放，确认没有其他 `mobileuse setup android` 进程后再移除该锁。
- 安装失败时，`error.message` 先说明失败原因，再列出清理警告。若恢复旧安装也失败，请保留提示路径下的备份。
- Java 或 SDK 检查失败时，确认 `PATH` 中的 JDK 和 `ANDROID_HOME` 指向可用环境。守护进程沿用启动时的环境，修改后按[重启步骤](daemon-stop.md)处理。仅补装 Kotlin 时无需重启。
- 下载或校验失败时检查 Maven Central 连接与可用磁盘空间，再执行安装。若求值仍失败，按 [eval](eval.md) 核对 `error.data.execution` 后再决定下一步。
