# `muse longpress`

持有设备锁后，在 Android 或 iOS 模拟器上按住一个节点或全屏坐标，再于同一位置抬起。目标、应用限定、[实时选点和错误](../../.agents/skills/mobileuse/references/tap.md)与 `tap` 相同。只指定坐标和设备锁时无需 SDK。

```bash
muse longpress @12
muse longpress 540,1200 --duration 800 --timeout 5s
```

`--duration` 默认 1000 毫秒，接受 1 到 2147483647 之间的十进制整数。零、负数、小数、单位后缀、溢出或重复传参在发送前返回 `INVALID_ARGS`。`--timeout` 是包括排队、准备和发送在内的命令总预算，沿用[带单位的时长](../cli.md#3-统一格式)。按压时间应给准备和回执留出余量。

## 结果与取消

[JSON 回执](../../.agents/skills/mobileuse/SKILL.md#判断输入结果)保留设备、后端和实际落点，按引用操作另带 `target`。应用按自己的时长阈值和手势竞争规则处理，短时按压可能触发点击。可通过[操作后的界面](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)或业务状态确认效果。

按下后取消、超时或断连可能已经触发业务回调。支持中断的后端会尝试提前抬起，抬起本身也可能触发点击。AOSP 从 Android 10（API 29）开始支持独立按下和抬起，实际按[设备命令能力](../architecture/ui-input.md#长按与中断)判断。仅支持整段手势的 Android 设备（如 API 24–28）会继续按住到指定时长，后续设备操作排队等待。不要自动重试。

| 错误回执 | 含义 |
|---|---|
| `error.data.delivery=not_sent` | 提交前停止，没有输入 |
| `delivery=unknown`，`release=confirmed` | 输入结果未知，后端已确认释放 |
| `delivery=unknown`，`release=unknown` | 回执返回时无法确认抬起，可能仍在按压或设备连接已中断 |

CLI 已退出或取消请求时，如果后端未能确认释放，`mused` 将时间、动作、错误码和未知状态写入 `$MUSE_HOME/input-errors.log`。

取消和超时保留已有引用，可以继续使用其他引用。应用断连后旧引用失效，重连后用 `tree` 或 `find` 取得新引用。

## 验证

[双端示例](../../e2e/flutter/input.e2e.ts)用同一控件的按下、抬起时间和互斥回调检查点击、长按和中断，另用相邻按钮验证队列顺序和引用复用。在已启动的测试设备上运行对应命令。四个环境的实测时长见[长按时序与中断](../research/ui-input.md#长按时序与中断)。

```bash
pnpm e2e flutter --platform android --device emulator-5554 --suite input --test longpress
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test longpress
```
