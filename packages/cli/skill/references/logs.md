## 查询已有日志

先按[设备锁](../SKILL.md#设备锁)取得锁。无须先运行 `apps`。用 `--app` 指定包名或 Bundle ID。进程号单独传给 `--pid`。已有 `MOBILEUSE_APP` 时可沿用 `apps` 返回的单个 `target`，设备须与锁一致，显式 `--pid` 优先。启动采集请使用不带 PID 的应用标识。

```sh
mobileuse logs --app com.example.shop --since 5m --tag Login --tag Auth --level warn
mobileuse logs --since 1m --level error | rg 'Exception|timeout'
mobileuse logs --since 5m --timeout 60s > logs.jsonl
```

系统可能已淘汰历史。Android 用 Logcat 中的 UID 和安装信息识别应用，已退出进程可能只有包名。iOS 模拟器按系统记录的进程身份识别第三方应用。只要身份记录仍在，应用卸载或改名重装后仍可用原 Bundle ID 查询历史。缺少身份时去掉 `--app`，按 PID 或正文查询。系统未保存的 Debug 消息和普通打印无法事后补回。

iOS 上仅指定 `--app` 时需要扫描系统保留的应用日志。较大的归档可能超过默认的 10s 期限。优先用 `--since` 限定时间范围，已知进程号时加上 `--pid`。需要完整历史时可显式延长期限，例如 `mobileuse logs --app com.example.shop --timeout 90s`。

## 实时监听

```sh
mobileuse logs --follow --timeout 60s > logs.jsonl &
listener=$!
# 等待 stderr 出现 {"ready":true}，再复现问题
rg 'Exception|timeout' logs.jsonl
kill "$listener"
```

监听期间可用同一把锁操作设备。读取结束、管道关闭、取消、主动解锁或超时会停止本次采集。就绪后无输出可能是没有匹配的新增记录。监听不会自动启动应用。

## 启动采集

```sh
mobileuse logs --app com.example.shop --launch --follow --timeout 30s
```

Android 在 Logcat 就绪后通过应用的启动入口打开目标。iOS 模拟器先启动统一日志监听，再为新进程绑定两个独立的终端。就绪表示监听通道可读，应用可能仍在启动。若已有进程，命令返回 `DEVICE_BUSY`，可去掉 `--launch` 监听后续输出。结束监听保留应用进程。查询启动崩溃时可按 `--tag AndroidRuntime` 查看堆栈。

iOS 模拟器在同一条 JSONL 流里通过 `source` 区分 `oslog`、`stdout`、`stderr`。Swift `print` 和可用的 Dart 标准流按行返回。应用 stderr 也写入 JSONL，CLI 自身的就绪和错误信息单独写到 stderr。标准流通常没有线程、标签或日志级别，指定这些筛选项会排除标准流。可用 `--text` 跨来源查找。指定 `--since` 时仍可读取本次启动的标准流，`receivedAt` 仅表示开发机接收时间。

从主屏幕或其他工具启动时，标准流沿用原有去向。普通查询或后开监听只能看到平台仍提供的记录。需要普通打印时，等应用退出后再使用 `--launch --follow` 复现。

## 在 Code Mode 中处理

```ts
const messages = []
await mobileuse.logs({
  tag: ["Login", "Auth"], level: "warn", since: "5m",
  onRecord(row) { messages.push(row.message) },
})
return messages
```

筛选项可传单个值或数组。每条记录调用一次 `onRecord`，可返回 Promise。返回 `false` 提前结束。脚本自行选择保留哪些字段。回调抛出的异常可通过 `try…catch` 捕获。调用超时后，已开始的回调可以继续执行，后续记录不再触发回调。

仅监听时传入 `follow: true`，可在 `onReady` 中执行要观察的操作。同时传入 `launch: true` 并提供 `onReady` 时，MobileUse 会等回调成功返回后再启动应用。回调返回 `false` 时，监听正常结束，应用不会启动。请勿在 `onReady` 中等待应用启动。可在 `onRecord` 中核对启动日志，或在并行任务中检查应用状态。
