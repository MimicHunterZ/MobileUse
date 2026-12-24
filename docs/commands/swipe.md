# `muse swipe`

持有设备锁后，在 Android 或 iOS 模拟器上发送一次直线滑动。方向 `up`、`down`、`left`、`right` 表示手指的移动方向。按引用操作需先从 [tree 或 find](tree.md) 取得引用。按屏幕或坐标操作无需 SDK，指定应用时仍检查前台归属。

```bash
muse swipe up
muse swipe @12 left --distance 0.3
muse swipe 540,1200 down --distance 240 --duration 450
muse swipe 240,900 660,300
```

## 轨迹

省略起点时从当前方向的屏幕中心起手。指定 `x,y` 时保留起点。指定 `@ref` 时按当前界面解析节点，优先避开独立按钮起手，整段轨迹留在节点的[可用区域](../architecture/ui-input.md#滑动轨迹)内。

`--distance` 默认 0.5。大于 0 且小于 1 的小数按屏幕轴长或节点沿该方向的最长连续可用像素数计算，四舍五入到整像素。正整数表示 px。默认距离到达屏幕边缘时停在有效像素内。显式距离无法满足、起止点越界或量化后重合时返回 `INVALID_ARGS`，不发送输入。直接给两个全屏坐标时不能再指定方向或距离。

`--duration` 默认 300 毫秒，取值为 1 至 2147483647 的无后缀十进制整数。`--timeout` 包括排队、准备、发送与回执时间。

## 结果与中断

[JSON 回执](../../.agents/skills/mobileuse/SKILL.md#判断输入结果)中的 `point` 和 `end` 分别为起点和终点，单位为全屏 px。引用回执带 `target`。滚动容器是否接管手势、滚动多少，由应用处理。可通过[操作后的界面](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)查看滚动结果。后续操作会重新查询原控件的当前位置。

[主动解锁](../architecture.md#4-设备锁与命令调度)、取消、超时或断连沿用[释放状态](longpress.md#结果与取消)。Android 已提交的滑动会继续到设定时长，后续操作排队等待。iOS 模拟器会尝试提前抬起。结果未知时避免自动重试。SDK 连接关闭后旧引用失效。

## 验证

在已启动的模拟器上运行。测试页面独立记录子项取消、手势回调和滚动位移。双模拟器的 `multi` 套件还会验证旋转前的旧引用、横屏斜线终点与重启恢复，执行过程中会重启两台模拟器。

```bash
pnpm e2e android --device emulator-5554 --suite touch
pnpm e2e ios --suite multi --device "$IOS16_UDID" --second-device "$IOS26_UDID"
pnpm e2e ios --device "$UDID" --suite swipe
pnpm e2e flutter --platform android --device emulator-5554 --suite input --test swipe
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test swipe
```
