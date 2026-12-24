# `muse doubletap`

在 Android 或 iOS 模拟器的同一位置连续点击两次。两次点击共用设备锁和一次选点，其他排队的设备操作在双击结束后执行。

```bash
muse doubletap @12
muse doubletap 540,1200 --interval 150
```

目标、应用限定和坐标单位同 [`tap`](../../.agents/skills/mobileuse/references/tap.md)。引用节点无需声明 `doubleClick`。第一次点击后即使页面移动，第二次仍使用原坐标。

`--interval` 指定第一次抬起到第二次按下的目标间隔，默认 100 毫秒。接受 1 到 2147483647 的十进制整数，不带后缀。[第二次按下前的检查](../architecture/ui-input.md#双击)、设备调度和输入传输可能延长实际间隔。`--timeout` 覆盖排队、定位、两次点击、中间等待和操作后采集。

## 结果与中断

两次点击都发送完成后，JSON 回执返回 `delivery=sent`，落点和引用字段同[点击回执](../../.agents/skills/mobileuse/references/tap.md#输出)。满足[界面采集条件](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)时，在第二次点击结束后采集一次。应用按自己的手势规则识别，间隔过长时可能触发两次单击。

在两次点击之间超时、取消或应用前台检查失败时，停止第二次点击。`error.data.completedTaps` 记录后端已确认按下并抬起的点击次数，包括中断时已确认的提前抬起。下例中第一次点击已抬起，等待期间命令超时。

```json
{"delivery":"unknown","release":"confirmed","completedTaps":1}
```

第二次点击已经提交但未确认释放时，`release` 为 `unknown`。若两次抬起均已确认，但命令超时或后端随后异常退出，错误回执保留 `completedTaps=2` 和 `release=confirmed`。回执丢失时可能没有 `completedTaps`，此时点击次数未知。输入可能已生效时，先检查界面，禁止自动重试。
