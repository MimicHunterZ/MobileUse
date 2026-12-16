# 操作前选点、设备注入与命中观察

2026-12-16，基线 `405cf7c`。验证 [#11](https://github.com/MimicHunterZ/MobileUse/issues/11) 的可达区域和实际命中问题，以及 [#6](https://github.com/MimicHunterZ/MobileUse/issues/6) 的节点复用问题。使用独立 Debug 原型和真实模拟器输入，未接入正式动作命令。原始观测与校验脚本保存在本轮实验包。

**建议设备注入触摸，在应用侧记录接收路径和接管过程。** View 和 UIKit 部分控件能确认具体接收者。Compose、SwiftUI、Flutter 可能由不同手势共享同一条路径。仅观察到路径时应保留推断标记，业务回调需要独立证据。已发出按下事件后，即使请求取消也可能改变界面。

## 实验方法

| 环境 | 操作与独立预期 |
|---|---|
| Android API 37、Compose 1.12.1，1080 × 2400 px | 独立 APK，观察窗口分发与触摸目标，使用 adb 发送 16 次点击和 2 次滑动。核对示例控件的实际回调、取消记录和位移。另用 RecyclerView 1.4.0、LazyColumn 和软键盘验证重绑定与视口变化。 |
| Xcode 26.6，iOS 16.0 iPhone 14 Pro 和 iOS 26.5 iPhone 17 Pro | 将测试观察器与 [Interactions](../../e2e/ios/Sources/Host/Interactions.swift) 和 SDK 的 Debug 产物链接到独立测试 App。由 `muse tree` 读全屏 px，独立 macOS 程序通过 SimulatorKit 的 Indigo HID 注入，每个场景前后核对 PID。对照 UIKit 的目标回调和 [SwiftUI 回执](../../e2e/ios/Sources/Host/Interactions.swift#L23)。 |
| Flutter 3.47.6、Dart 3.13.5，Android API 37 与 iOS 26.5 | 使用[双引擎宿主](../../e2e/flutter/)，自定义测试 Binding 保存实际分发路径，指针全局路由重新命中并比对对象身份。两端各 12 组，Android 用 adb，iOS 先用 idb，再用独立 HID 程序复测 12 组。 |

上述输入均发生在测试应用。原型中的回调日志、自定义 Binding、测试标签和主线程重读入口只用于对照。生产接入仍需满足 [ADR 0004](../adr/0004-build-only-integration.md) 的宿主零业务修改约束。

## 从快照重新定位

- **RecyclerView**。读首行的 View 身份、稳定数据 ID 与矩形。更新数据后，首行 View 身份和 y 范围 490–622 px 不变，点击回调从 0 变为 100。滚动后该 View 绑定到 109，y 范围变成 782–914 px，点按得到 109。应检查数据项身份，再基于当前布局选点。
- **LazyColumn**。使用默认位置键替换数据，首行语义 ID 4、布局对象标识和 y 范围 1090–1221 px 保持不变，标签和回调从 row0 换成 row100。滚动后观察到布局复用并分配新的语义 ID。已有 [ComposeNodeHandle](../../sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeProvider.kt#L49) 的布局存活检查需要结合可核对的内容标识。
- **UIKit**。以按钮的弱引用和原始标识作为测试绑定。移动后重算得到 (190, 285) pt，点击仍命中原按钮。随后原对象改绑为 item-B，按旧标识查找返回过期，未向新内容发送目标点击。该用例模拟重新绑定，未覆盖 UITableView 实际回收。
- **Flutter**。按下 row-0 后替换子树。抬起时同点重算命中 row-1，两个宿主都未触发行点击。原始按下路径仍属于旧节点。两个活跃引擎及替换后的新引擎均出现 viewId 0、首个 pointer 1、原生挂载编号 0。关联需包含引擎实例和代次，动作开始时保留节点描述。

数据 ID、明确业务标识和框架绑定可提供身份线索。仅有布局、坐标或对象身份时，无标识重绑定仍有歧义。文本更新也可能来自同一业务项。单个控件何时判为过期、如何反馈给 Agent，见[讨论草案 #55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

## 可达区域与实际命中

Android 原生按钮中心 y=75 px 被状态栏占用。根据可见窗口上边界 128 px 裁剪后，(450,139) 命中上层，扣除已知单个矩形后 (765,139) 命中底层。Compose 在 (433,942) 命中前景，(735,942) 命中后方。滚动后重读 View 与 Compose 的位置，按更新后的位置分别触发 row2 和 item1。键盘弹出时窗口可见下边界从 2337 px 缩至 1517 px，LazyColumn 的 row115 仍报告 y=1512–1643 px。在仅露出的 5 px 内点击 y=1514 触发该行。

iOS 两个系统各记录 7 组 UIKit 操作、14 组区域点击、8 组 SwiftUI 手势，均收到对应的按下、抬起。使用 [occlusion.remaining](../commands/tree.md#ios-遮挡证据) 中面积最大的候选矩形中心，中央遮挡、边缘遮挡、内部孔洞、窄条四组均触发预期底层回执。联合覆盖的剩余矩形为空，按节点实验未注入，另用左右两个独立对照点命中各自的上层按钮。圆形遮挡使用预先指定的对照点。参照[原有独立输入](ios-validation.md#双版本快照报告)，iOS 16 上两侧各露出 6 pt 的窄条曾无回调，本次直接 HID 两侧都能命中。

**建议仅在可靠的实时触摸区域约束排除所有位置时返回 `NOT_HITTABLE`。** 已有快照遮挡、单点命中测试、候选点全部落空、固定宽度或事件没有触发回调都不能单独作此判定。原型的已知覆盖样本验证了选点策略，任意形状、透明拦截、自定义命中与外部窗口的完备识别仍待验证。实际命令不应通过多次真实注入尝试候选点。

## 观察能确认的内容

| 层级 | 实测结果与边界 |
|---|---|
| Android View | 分发中读取 `mFirstTouchTarget`，滚动时子项收到 CANCEL，目标缩至父滚动容器。UP 分发后目标链已清空。Dialog 与 Popup 的事件不经过 Activity 回调，分别包装窗口和保留原拦截器后均正常触发。实验依赖内部字段与 50 ms 窗口轮询，短时窗口和不同系统版本需单独验证。 |
| Compose | 点击和滚动的按下路径都含父滚动与子点击，消费标记相同，实际分别触发子项和滚动。[事件消费](https://developer.android.com/develop/ui/compose/touch-input/pointer-input/understand-gestures)要和手势结果分开。AndroidView 混排中，原生路径止于 AndroidComposeView，Compose 路径到挂载位置，实际是内部 View 收到点击。 |
| UIKit / SwiftUI | UIApplication 观察到按下视图，UIControl 的发出动作与示例回调可核对。同一 SwiftUI 宿主内多个按钮共享视图和识别器，抬起时 [UITouch.view](https://developer.apple.com/documentation/uikit/uitouch/view) 可为空。同时识别时页面只显示最后一次回调。纵拖后，16.0 本轮显示子视图纵拖，列表首行 y 未变。26.5 首行从 1901 移至 1377 px，回执仍显示前一次“拖动”。结果与原 XCUITest 记录有差异，输入时序和测试构建未完全对齐。 |
| Flutter | 两端重算的 24 次按下路径都与分发路径一致，同点轻点、长按、横拖分别触发 inner.tap、inner.long、outer.drag。原生控件左侧命中挂载点 0，右侧被 Flutter 遮罩接收。Dart 路径止于挂载点，原生后代仍需宿主验证。参见 [GestureBinding 分发](https://api.flutter.dev/flutter/gestures/GestureBinding/handlePointerEvent.html) 和 [手势竞争](https://docs.flutter.dev/ui/interactivity/gestures)。 |

建议常规结果只在接收者与快照节点能唯一关联时报告确定的 `hit`，候选标记 `inferred`。仅观察到宿主时不虚构内部节点。可用 `--trace` 记录按下、取消、接管、同时识别与结束。若监控不完整，要区分未知与明确未送达。

## iOS 后端与中断

独立辅助程序通过 Xcode 本机的 SimulatorKit 构造输入，未链接 idb、Python 客户端或 gRPC 服务。参阅 [Indigo 传输](https://github.com/meta/idb/blob/main/FBSimulatorControl/HID/SimulatorIndigoHIDClient.swift) 和 [事件构造](https://github.com/meta/idb/blob/main/FBSimulatorControl/HID/SimulatorIndigoHID.swift)。本机调用 SimulatorKit 原生构造函数即可发送单指事件。14 组区域点击指定持续 50 ms，常驻进程写入到收齐回执的中位数约为 53 ms 和 52 ms，含手势时长，未包含 CLI 启动、SDK 查找和业务完成时间。

两个系统横屏 rotation=90 时，显示坐标 (300,570) px 在 3 倍屏上都命中 UIKit (100,190) pt。屏幕方向转换需要独立于比例换算。HOME 后目标 App 均退出活动会话。按住期间约 160 ms 发送 SIGTERM，辅助程序补发抬起，两端均触发按钮点击，后续触摸正常。**第一次按下可能送达后，取消只停止后续工作，无法撤销已触发的操作。** [基础操作 #39](https://github.com/MimicHunterZ/MobileUse/issues/39) 禁止此时自动重放。操作本身保留当前快照，若 SDK 断连则按[现有规则](../commands/tree.md#2-引用与文件)清理。

本轮仅验证单指及 HOME，未覆盖 Xcode 27 DTUHID、iOS 真机、多指、强制终止恢复和端到端时延。Android 首次冷启动出现系统服务和弹窗干扰，恢复后使用完整序列重新验收。现有观测尚未形成 SDK 的通用实时绑定和监控接口。

## Android 坐标点击接入验证

2026-12-16，在基线 `68634e8` 上接入 [#40](https://github.com/MimicHunterZ/MobileUse/issues/40)。从[正式 CLI](../commands/tap.md) 进入，Android API 26 和 37 分别运行 [A15 回归](../../e2e/android.test.ts)。每台设备连续执行一次限定 App 的点击和一次仅限定设备的点击，窗口收到两次指定位置的按下。原引用仍显示计数 0，主动重采后为 2。

以下用例为独立手工验证，使用隔离的 `MUSE_HOME` 和两台模拟器。

| 场景 | 结果 |
|---|---|
| `muse apps` 为空时点击系统设置中的网络入口 | 两端均打开网络设置，焦点窗口随之改变。 |
| API 26 横屏 1920 × 1080 | `1234,509` 与窗口收到的坐标一致。`431,1200` 越界，返回 `INVALID_ARGS`。 |
| 暂停设备 A 上读取窗口的 adb 子进程，发起其他请求 | A 的排队超时返回 `not_sent`，关闭排队或准备中的 CLI 均无新增按下。设备 B 同时点击成功。 |
| 暂停应用发现或窗口检查期间的 adb 子进程，释放并重新申请设备锁 | 恢复后旧请求返回 `LOCK_REQUIRED`，示例没有收到按下。 |
| 在 adb 点击子进程启动后、回执前暂停该进程，等到 700 ms 命令超时 | 不同暂停时机分别观察到 0 次和 1 次按下。两者都返回 `unknown`，无自动补发，原快照仍有效。 |
| 同时连接原生示例、Flutter 示例和另一台设备的原生示例 | 指定后台应用返回 `APP_NOT_FOREGROUND`。点击前台应用和直接点击设备后，三份快照的编号、文件路径、文件内容和搜索结果均保持不变。 |

## Android View 引用点击接入验证

在同一基线接入 [#41](https://github.com/MimicHunterZ/MobileUse/issues/41)。Android API 26、37 使用[引用示例](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)和真实 CLI。用一次限深采集建立快照，搜索未展示的两个按钮。第一次点击 Move 后，原按钮向右移动自身宽度的 70%，由父级裁剪，原中心露出另一个按钮。点击 Remove 后，示例在原位置创建同名替代按钮。

- 原 Remove 引用返回 `NOT_FOUND`，仍能展开原记录。再次使用原 Move 引用时点击位置右移，重采得到的回调序列为 `move remove move`，底层按钮和替代按钮均未触发。重采与重启 App 后分别核对旧引用返回 `STALE_REF`。
- 通过 adb 转发直接连接两个版本的真实 SDK。连续两次采集得到相同局部编号，使用前一次采集 ID 定位返回 `STALE_REF`。取消定位后仍能使用当前采集，再建立另一连接抢占会话，沿用原采集 ID 定位被拒绝，重采后恢复。
- API 26 安装接入前的旧版示例，`find` 能找到 A15 递增按钮。按引用操作返回 `UNSUPPORTED` 和 `not_sent`，重采计数仍为 0。
- [编号回归](../../packages/mused/src/discovery-refs-find.test.ts)用构造的完整树复现 [#38](https://github.com/MimicHunterZ/MobileUse/issues/38) 的同号节点，另覆盖页面与根重号。搜索保留原行为，目标或依赖的窗口根有编号冲突时仅阻止相关点击。
