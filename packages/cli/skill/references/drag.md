## 选择目标和时序

需要按住控件移动、排序或放置时选 `drag`。只需滚动页面时用 [swipe](swipe.md)。

先确认列表项的业务内容和放置目标。两端的引用在同一应用内同时定位。按下后即使列表滚动或重新排列，终点仍采用按下前确定的位置。

控件声明的 `drag` 或 `longPressDrag` 可帮助选择手势。需要长按启动时设置 `--hold`，再用 `--duration` 控制移动时间。到达目标后需要等待应用响应再抬起时设置 `--pause`。设备帧间隔与调度会影响实际时长，`--timeout` 需覆盖排队、定位、三个阶段和回执。

## 示例

已持锁并确认目标后，按任务选择一条。第一条长按后拖至另一控件并停留，第二条向右拖动屏幕宽度的三成。

```bash
mobileuse drag @12 @25 --hold 800 --duration 400 --pause 300
mobileuse drag @12 right --distance 0.3
mobileuse drag @12 800,600
mobileuse drag 200,300 @25
mobileuse drag 200,300 800,900
mobileuse drag @12 right --distance 240
```

## 结果与中断

通过[操作后的界面](../SKILL.md#操作后的界面)或应用回调确认排序和放置结果。取消、超时或主动解锁时，停止移动，Android 和 DTUHID 尝试取消当前触摸，Indigo 尝试提前抬起。应用可能已经处理拖动或放置，按[输入结果](../SKILL.md#判断输入结果)核对释放状态，先重新观察列表再决定下一步。
