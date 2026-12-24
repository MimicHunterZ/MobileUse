# `muse drag`

持有设备锁后，在 Android 或 iOS 模拟器上连续执行一次单指拖动。手指在起点按下，沿直线移到终点后抬起。两个端点可以分别指定节点引用或全屏 px 坐标，也可以从指定起点按手指方向移动。

```bash
muse drag @12 @25
muse drag @12 @25 --hold 800 --duration 400 --pause 300
muse drag @12 800,600
muse drag 200,300 @25
muse drag 200,300 800,900
muse drag @12 right --distance 240
muse drag 540,1200 up --distance 0.3
```

## 目标与轨迹

起点必填。引用沿用 [tap 的选点规则](../architecture/ui-input.md#实时定位)，两端从同一应用、同一次实时查询选点。轨迹允许移出起点节点。按下后，即使列表滚动或重新排序，终点仍保持按下前确定的位置。纯坐标操作未限定应用时只需设备锁。

方向接受 `up`、`down`、`left`、`right`。`--distance` 的正整数值表示 px，大于 0 且小于 1 的小数表示屏幕对应轴长的比例，四舍五入到整像素。省略距离时默认半屏，最多移动到屏幕边缘。指定终点时不能传 `--distance`。显式距离无法满足、坐标越界或设备量化后两点重合时返回 `INVALID_ARGS`，不发送输入。

## 时序

| 参数 | 默认值（毫秒） | 行为 |
|---|---:|---|
| `--hold` | 0 | 按下后在起点保持静止。需要长按启动拖动时显式指定 |
| `--duration` | 300 | 从起点移动到终点 |
| `--pause` | 0 | 到达终点后保持静止，再抬起 |

三个参数均为无后缀十进制整数，最大值为 2147483647。移动时长必须为正，两端等待时长允许为零。节点的 `drag` 和 `longPressDrag` 声明仅供调用方参考。设备帧间隔与调度会影响实际时长。`--timeout` 覆盖排队、定位、三个阶段和回执。

## 结果与中断

[JSON 回执](../../.agents/skills/mobileuse/SKILL.md#判断输入结果)的 `point`、`end` 为设备后端使用的全屏 px 坐标。起点引用记为 `target`，终点引用记为 `endTarget`。可通过[操作后的界面](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)和业务状态确认排序或拖放结果。

取消、超时或主动解锁后，已按下的触点尝试在最后确认的位置抬起。抬起仍可能触发放置。沿用[发送与释放状态](longpress.md#结果与取消)，结果未知时避免自动重试。

## 验证

[双端用例](../../e2e/flutter/input.e2e.ts)用应用收到的单指事件、时间戳和手势回调核对起止位置、各阶段时序、中断与引用有效期。[四个环境的时序与中断实测](../research/ui-input.md#拖动时序与中断)记录了回调和设备队列顺序。在已启动的测试设备上执行对应命令。

```bash
pnpm e2e flutter --platform android --device emulator-5554 --suite input --test drag
pnpm e2e flutter --platform ios --device "$UDID" --suite input --test drag
```
