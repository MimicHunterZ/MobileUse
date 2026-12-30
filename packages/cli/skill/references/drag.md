## 选择目标和时序

需要按住控件移动、排序或放置时选 `drag`。只需滚动页面时用 [swipe](swipe.md)。

先确认列表项的业务内容和放置目标。两端的引用在同一应用内同时定位。按下后即使列表滚动或重新排列，终点仍采用按下前确定的位置。

控件声明的 `drag` 或 `longPressDrag` 可帮助选择手势。需要长按启动时设置 `--hold`，再用 `--duration` 控制移动时间。到达目标后需要等待应用响应再抬起时设置 `--pause`。`--timeout` 要长于这三个阶段的总时长，给排队、定位和结果采集留出时间。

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

通过[操作后的界面](../SKILL.md#操作后的界面)或应用回调确认排序和放置结果。中断时目标可能已放下。按[输入结果](../SKILL.md#判断输入结果)检查释放状态，重新确认列表顺序和目标位置后再操作。
