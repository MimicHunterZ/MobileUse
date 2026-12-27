## 查询已有日志

先按[设备锁](../SKILL.md#设备锁)取得锁。无须先运行 `apps`。用 `--app` 指定包名或 Bundle ID。进程号单独传给 `--pid`。

```sh
mobileuse logs --app com.example.shop --since 5m --tag Login --tag Auth --level warn
mobileuse logs --since 1m --level error | rg 'Exception|timeout'
mobileuse logs --since 5m --timeout 60s > logs.jsonl
```

系统可能已淘汰历史。Android 用 Logcat 中的 UID 和安装信息识别应用，已退出进程可能只有包名。iOS 模拟器按进程映像路径识别应用，旧路径可用唯一匹配的映像 UUID 和进程文件名核对，系统未保存的 Debug 消息和普通打印无法事后补回。查询同名进程时可用 `--pid` 核对。无结果时去掉依赖身份的条件或扩大时间范围。设备全部历史较长时可调大 `--timeout`。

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

Android 在 Logcat 就绪后通过应用的启动入口打开目标。就绪表示监听通道可读，应用可能仍在启动。若已有进程，命令返回 `DEVICE_BUSY`，可去掉 `--launch` 监听后续输出。结束监听保留应用进程。查询启动崩溃时可按 `--tag AndroidRuntime` 查看堆栈。

## 在 Code Mode 中处理

```ts
const messages = []
await mobileuse.logs({
  tag: ["Login", "Auth"], level: "warn", since: "5m",
  onRecord(row) { messages.push(row.message) },
})
return messages
```

筛选项可传单个值或数组。每条记录调用一次 `onRecord`，可返回 Promise。返回 `false` 提前结束。脚本自行选择保留哪些字段。实时监听时传入 `follow: true`，可传 `onReady` 回调，在此回调中执行要观察的操作。
