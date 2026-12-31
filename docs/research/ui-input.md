# 操作前选点、设备注入与命中观察

> 本文按实验日期保留原型、[冻结快照定位](../adr/0013-snapshot-target-resolution.md)及设备输入的实测结果。现行方案见 [ADR 0017](../adr/0017-session-node-references.md) 和[实时节点查询](../architecture/live-node-queries.md)，移动和替换实验见[会话引用接入后的 Android 实测](live-target-resolution.md#会话引用接入后的-android-实测)。

## 现有快照能提供哪些几何证据

在基线 `760fb6c` 上复查六份 `mobileuse-*-review.html`。从内嵌报告数据中提取同时含 `snapshotId`、`screen`、`tree` 的完整记录，递归统计 `tree` 及其子节点，不计页面，不按跨快照对象去重。

| 报告 | 快照数 | 节点数 | 标记 blocked | 带 ext.occlusion |
|---|---:|---:|---:|---:|
| Android View 与 Compose | 54 | 1,048 | 94 | 0 |
| Flutter Android | 25 | 11,031 | 20 | 0 |
| Flutter iOS 16.0 | 26 | 11,547 | 34 | 14 |
| Flutter iOS 26.5 | 26 | 11,547 | 34 | 14 |
| UIKit 与 SwiftUI 16.0 | 20 | 3,600 | 11 | 22 |
| UIKit 与 SwiftUI 26.5 | 20 | 4,070 | 10 | 21 |
| 合计 | 171 | 42,843 | 203 | 71 |

所有节点均含 `bounds`，其中 1,863 个宽或高非正。203 个 `blocked` 节点中，154 个缺少 `ext.occlusion`，49 个有完整覆盖记录。此外还有 10 个部分覆盖、12 个路径覆盖记录。两个统计列并非包含关系。不能仅凭存在 `bounds` 或一个遮挡者编号判断任意目标的有效区域。

Android 和 Compose 已在采集时计算部分裁剪与上层覆盖，输出的 `bounds` 仍可能是完整布局框。iOS 已有剩余矩形和形状证据。Flutter 的局部裁剪信息还需结合原生挂载和坐标转换。建议优先复用已有信息，补充必要的[跨端几何证据](../architecture/ui-input.md#快照几何证据)，再在操作时计算落点。

## 设备注入原型

2026-12-16，基线 `405cf7c`。验证 [#11](https://github.com/MimicHunterZ/MobileUse/issues/11) 的可达区域和实际命中问题，以及 [#6](https://github.com/MimicHunterZ/MobileUse/issues/6) 的节点复用问题。使用独立 Debug 原型和真实模拟器输入，未接入正式动作命令。原始观测与校验脚本保存在本轮实验包。

**建议设备注入触摸，在应用侧记录接收路径和接管过程。** View 和 UIKit 部分控件能确认具体接收者。Compose、SwiftUI、Flutter 可能由不同手势共享同一条路径。仅观察到路径时应保留推断标记，业务回调需要独立证据。已发出按下事件后，即使请求取消也可能改变界面。

## 实验方法

| 环境 | 操作与独立预期 |
|---|---|
| Android API 37、Compose 1.12.1，1080 × 2400 px | 独立 APK，观察窗口分发与触摸目标，使用 adb 发送 16 次点击和 2 次滑动。核对示例控件的实际回调、取消记录和位移。另用 RecyclerView 1.4.0、LazyColumn 和软键盘验证重绑定与视口变化。 |
| Xcode 26.6，iOS 16.0 iPhone 14 Pro 和 iOS 26.5 iPhone 17 Pro | 将测试观察器与 [Interactions](../../demos/ios/Sources/Host/Interactions.swift) 和 SDK 的 Debug 产物链接到独立测试 App。由 `mobileuse tree` 读全屏 px，独立 macOS 程序通过 SimulatorKit 的 Indigo HID 注入，每个场景前后核对 PID。对照 UIKit 的目标回调和 [SwiftUI 回执](../../demos/ios/Sources/Host/Interactions.swift#L28-L37)。 |
| Flutter 3.47.6、Dart 3.13.5，Android API 37 与 iOS 26.5 | 使用[双引擎宿主](../../demos/flutter/)，自定义测试 Binding 保存实际分发路径，指针全局路由重新命中并比对对象身份。两端各 12 组，Android 用 adb，iOS 先用 idb，再用独立 HID 程序复测 12 组。 |

上述输入均发生在测试应用。原型中的回调日志、自定义 Binding、测试标签和主线程重读入口只用于对照。生产接入仍需满足 [ADR 0004](../adr/0004-build-only-integration.md) 的宿主零业务修改约束。

## 从快照重新定位

- **RecyclerView**。读首行的 View 身份、稳定数据 ID 与矩形。更新数据后，首行 View 身份和 y 范围 490–622 px 不变，点击回调从 0 变为 100。滚动后该 View 绑定到 109，y 范围变成 782–914 px，点按得到 109。这类业务数据身份问题见 #55。
- **LazyColumn**。使用默认位置键替换数据，首行语义 ID 4、布局对象标识和 y 范围 1090–1221 px 保持不变，标签和回调从 row0 换成 row100。滚动后观察到布局复用并分配新的语义 ID。[基线的布局存活检查](https://github.com/MimicHunterZ/MobileUse/blob/405cf7c48fda3a313fc9523d4b2659cc403ee7a7/sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeProvider.kt#L49-L62)无法区分这种换绑。
- **UIKit**。以按钮的弱引用和原始标识作为测试绑定。移动后重算得到 (190, 285) pt，点击仍命中原按钮。随后原对象改绑为 item-B，按旧标识查找返回过期，未向新内容发送目标点击。该用例模拟重新绑定，未覆盖 UITableView 实际回收。
- **Flutter**。按下 row-0 后替换子树。抬起时同点重算命中 row-1，两个宿主都未触发行点击。原始按下路径仍属于旧节点。两个活跃引擎及替换后的新引擎均出现 viewId 0、首个 pointer 1、原生挂载编号 0。关联需包含引擎实例和代次，动作开始时保留节点描述。

数据 ID、明确业务标识和框架绑定可提供身份线索。仅有布局、坐标或对象身份时，无标识重绑定仍有歧义。文本更新也可能来自同一业务项。单个控件何时判为过期、如何反馈给 Agent，见[讨论草案 #55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

## 可达区域与实际命中

Android 原生按钮中心 y=75 px 被状态栏占用。根据可见窗口上边界 128 px 裁剪后，(450,139) 命中上层，扣除已知单个矩形后 (765,139) 命中底层。Compose 在 (433,942) 命中前景，(735,942) 命中后方。滚动后重读 View 与 Compose 的位置，按更新后的位置分别触发 row2 和 item1。键盘弹出时窗口可见下边界从 2337 px 缩至 1517 px，LazyColumn 的 row115 仍报告 y=1512–1643 px。在仅露出的 5 px 内点击 y=1514 触发该行。

iOS 两个系统各记录 7 组 UIKit 操作、14 组区域点击、8 组 SwiftUI 手势，均收到对应的按下、抬起。使用 [occlusion.remaining](../architecture/ui-snapshot.md#ios-遮挡证据) 中面积最大的候选矩形中心，中央遮挡、边缘遮挡、内部孔洞、窄条四组均触发预期底层回执。联合覆盖的剩余矩形为空，按节点实验未注入，另用左右两个独立对照点命中各自的上层按钮。圆形遮挡使用预先指定的对照点。参照[原有独立输入](ios-validation.md#双版本快照报告)，iOS 16 上两侧各露出 6 pt 的窄条曾无回调，本次直接 HID 两侧都能命中。

**原型建议仅在可靠约束排除全部有效位置时返回 `NOT_HITTABLE`。** 普通控件遮挡的选点偏好以 ADR 0012 为准。 已有快照遮挡、单点命中测试、候选点全部落空、固定宽度或事件没有触发回调都不能单独作此判定。原型的已知覆盖样本验证了选点策略，任意形状、透明拦截、自定义命中与外部窗口的完备识别仍待验证。实际命令不应通过多次真实注入尝试候选点。

## 观察能确认的内容

| 层级 | 实测结果与边界 |
|---|---|
| Android View | 分发中读取 `mFirstTouchTarget`，滚动时子项收到 CANCEL，目标缩至父滚动容器。UP 分发后目标链已清空。Dialog 与 Popup 的事件不经过 Activity 回调，分别包装窗口和保留原拦截器后均正常触发。实验依赖内部字段与 50 ms 窗口轮询，短时窗口和不同系统版本需单独验证。 |
| Compose | 点击和滚动的按下路径都含父滚动与子点击，消费标记相同，实际分别触发子项和滚动。[事件消费](https://developer.android.com/develop/ui/compose/touch-input/pointer-input/understand-gestures)要和手势结果分开。AndroidView 混排中，原生路径止于 AndroidComposeView，Compose 路径到挂载位置，实际是内部 View 收到点击。 |
| UIKit / SwiftUI | UIApplication 观察到按下视图，UIControl 的发出动作与示例回调可核对。同一 SwiftUI 宿主内多个按钮共享视图和识别器，抬起时 [UITouch.view](https://developer.apple.com/documentation/uikit/uitouch/view) 可为空。同时识别时页面只显示最后一次回调。纵拖后，16.0 本轮显示子视图纵拖，列表首行 y 未变。26.5 首行从 1901 移至 1377 px，回执仍显示前一次“拖动”。结果与原 XCUITest 记录有差异，输入时序和测试构建未完全对齐。 |
| Flutter | 两端重算的 24 次按下路径都与分发路径一致，同点轻点、长按、横拖分别触发 inner.tap、inner.long、outer.drag。原生控件左侧命中挂载点 0，右侧被 Flutter 遮罩接收。Dart 路径止于挂载点，原生后代仍需宿主验证。参见 [GestureBinding 分发](https://api.flutter.dev/flutter/gestures/GestureBinding/handlePointerEvent.html) 和 [手势竞争](https://docs.flutter.dev/ui/interactivity/gestures)。 |

原型曾考虑用 `--trace` 记录按下、取消、接管、同时识别与结束，只在接收者能唯一关联到快照节点时报告 `hit`，候选标为 `inferred`。仅观察到宿主时，内部接收者仍未知。现行[输入回执](../architecture/ui-input.md#输入失败回执)区分未发送和交付未知。

## iOS 后端与中断

独立辅助程序通过 Xcode 本机的 SimulatorKit 构造输入，未链接 idb、Python 客户端或 gRPC 服务。参阅 [Indigo 传输](https://github.com/meta/idb/blob/main/FBSimulatorControl/HID/SimulatorIndigoHIDClient.swift) 和 [事件构造](https://github.com/meta/idb/blob/main/FBSimulatorControl/HID/SimulatorIndigoHID.swift)。本机调用 SimulatorKit 原生构造函数即可发送单指事件。14 组区域点击指定持续 50 ms，常驻进程写入到收齐回执的中位数约为 53 ms 和 52 ms，含手势时长，未包含 CLI 启动、SDK 查找和业务完成时间。

两个系统横屏 rotation=90 时，显示坐标 (300,570) px 在 3 倍屏上都命中 UIKit (100,190) pt。屏幕方向转换需要独立于比例换算。当时的 SDK 在 HOME 后主动结束会话。按住期间约 160 ms 发送 SIGTERM，辅助程序补发抬起，两端均触发按钮点击，后续触摸正常。**第一次按下可能送达后，取消只停止后续工作，无法撤销已触发的操作。** [基础操作 #39](https://github.com/MimicHunterZ/MobileUse/issues/39) 禁止此时自动重放。当时操作本身保留快照，SDK 断连后清理。现行规则见[引用与恢复](../../.agents/skills/mobileuse/references/tree.md#引用与恢复)。

本轮仅验证单指及 HOME，未覆盖 Xcode 27 DTUHID、iOS 真机、多指、强制终止恢复和端到端时延。Android 首次冷启动出现系统服务和弹窗干扰，恢复后使用完整序列重新验收。现有观测尚未形成 SDK 的通用实时绑定和监控接口。

## iOS 点击时长选择

立即抬起时，窗口可以收齐按抬，SwiftUI `Toggle` 却经常没有切换。[内置点击](../../packages/mobileuse-daemon/src/input/simulator-input.ts)选择 50 ms 的依据是两种传输下的开关实际变化。

2026-12-30，macOS 27.3.1、Xcode 27.3、CoreSimulator 1215.3。先在 `dtuhidd` 启动前单独测试 Indigo，再用 DTUHID 点击同一开关中心。每档 20 次，窗口都收到 20 对 `began / ended`。表中为开关实际值变化次数。

| 传输与运行时 | 立即抬起 | 10 ms | 50 ms |
|---|---|---|---|
| Indigo · iOS 18.5 | 5 | 15 | 20 |
| Indigo · iOS 26.5 | 5 | 17 | 20 |
| DTUHID · iOS 18.5 | 0 | 10 | 20 |
| DTUHID · iOS 26.5 | 5 | 8 | 20 |

Indigo 在按下确认后立即抬起，随机打乱测试顺序并将点击间隔拉长至 0.8～0.9 秒，两版合计切换 9/24 次，50 ms 组为 24/24。Indigo 的 30 ms 组也全通过。系统最低时长未知。旧版宿主沿用既有时序。日常回归逐次核对开关值，仅在时序、输入路径或控件处理机制变化影响结论，或出现反例时重做时长对照。

## DTUHID 就绪与释放确认

同一宿主上的 iOS 18.5 和 26.5 使用独立发送器、模拟器内的 HID 计数及 UIKit 窗口和按钮回调对照。当前实现见[模拟器输入](../architecture/ui-input.md#4-设备后端与框架扩展)。

- 首次查询服务后立即按抬、收齐查询回复并关闭，窗口收到 0/20 次。等待虚拟触屏登记后立即按抬并关闭，26.5 仍仅 3/5 次命中。人为把目标服务改为未登记的 258 后，普通查询和屏障仍回复，触屏计数不变。直接为触摸请求设置屏障会跳过该触摸。
- 先取唯一新增的触屏注册 ID，在零触点的新连接上发送一次 `resetGestureState` 并核对屏障和计数。18.5 的 16 条、26.5 的 32 条连接均从 0 增至 1。两版共 12 条只执行准备的连接均未产生窗口触摸。其余连接分别验证立即抬起、50 ms 点击和立即取消。登记前发送重置可能被丢弃，重试又可能产生迟到计数。
- 每份报告在该注册 ID 的 `ServiceRecords.EventTypeCounts.Digitizer` 中增加一次，包含静止帧、多指同帧和取消帧。断连清理也可能加一，因此每个释放事件还需原连接继续应答。计数记录事件进入 HID 系统，具体阶段由报告编码决定。应用实际接收者及效果另查窗口与控件回调。
- 18.5 同连接按顺序点击、取消、再点击，沿用相同触点索引时最后一次点击 0/6 命中，仅更换身份字段仍为 0/6，更换索引后为 6/6。26.5 上交替使用 2～6 和 7～11 两组编号，单指、三指、五指和混合组共 96 个触点均按预期取消，四组随后的点击全部成功。取消后复用连接时应更换触点索引。
- 安装本地 npm 包后，18.5 和 26.5 的 SwiftUI 开关分别连续翻转 6/6、10/10 次。26.5 上 UIKit、SwiftUI 和 Flutter 双击各收到两对按抬和一次双击回调。18.5 按钮按下后强杀辅助进程，窗口记录抬起并触发点击，命令保留 `DISCONNECTED` 和两个 `unknown`。26.5 终止 CLI 时，辅助进程仍可发送取消，按钮收到 `touchCancel`，下一次点击正常。
- 26.0.1 上通过 SDK 的偏移窗口验收，竖屏和横屏 `rotation=90` 的 (300,570) px 均记录为 (100,190) pt。点击局部遮挡的 `behindPartial` 引用触发原按钮，按同一引用提交取消未新增按钮回调。第一击后应用退到后台，双击返回 `APP_NOT_FOREGROUND`、`completedTaps=1` 和 `release=confirmed`。
- 在 26.5 的两次命令间主动终止计数进程，下一次点击返回 `DISCONNECTED`、`delivery=not_sent`，窗口无触摸。改在 26.0.1 的窗口收到长按的 `began` 后终止计数进程，窗口收到 `ended`，命令返回 `DISCONNECTED`、`delivery=unknown` 和 `release=unknown`。两组随后的独立点击均只触发一次。

## Android 坐标点击接入验证

2026-12-16，在基线 `68634e8` 上接入 [#40](https://github.com/MimicHunterZ/MobileUse/issues/40)。从[正式 CLI](../../.agents/skills/mobileuse/references/tap.md) 进入，Android API 26 和 37 分别运行 A15 回归。每台设备连续执行一次限定 App 的点击和一次仅限定设备的点击，窗口收到两次指定位置的按下。原引用仍显示计数 0，主动重采后为 2。

以下用例为独立手工验证，使用隔离的 `MOBILEUSE_HOME` 和两台模拟器。

| 场景 | 结果 |
|---|---|
| `mobileuse apps` 为空时点击系统设置中的网络入口 | 两端均打开网络设置，焦点窗口随之改变。 |
| API 26 横屏 1920 × 1080 | `1234,509` 与窗口收到的坐标一致。`431,1200` 越界，返回 `INVALID_ARGS`。 |
| 暂停设备 A 上读取窗口的 adb 子进程，发起其他请求 | A 的排队超时返回 `not_sent`，关闭排队或准备中的 CLI 均无新增按下。设备 B 同时点击成功。 |
| 暂停应用发现或窗口检查期间的 adb 子进程，释放并重新申请设备锁 | 恢复后旧请求返回 `LOCK_REQUIRED`，示例没有收到按下。 |
| 在 adb 点击子进程启动后、回执前暂停该进程，等到 700 ms 命令超时 | 不同暂停时机分别观察到 0 次和 1 次按下。两者都返回 `unknown`，无自动补发，原快照仍有效。 |
| 同时连接原生示例、Flutter 示例和另一台设备的原生示例 | 指定后台应用返回 `APP_NOT_FOREGROUND`。点击前台应用和直接点击设备后，三份快照的编号、文件路径、文件内容和搜索结果均保持不变。 |

## Android View 引用点击接入验证

以下为 `f5dbaf2` 的历史验证。当时的实时定位入口与区域算法的源码检索命令见[早期讨论 #57](https://github.com/MimicHunterZ/MobileUse/issues/57)。Android API 26、37 使用[引用示例](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt)和真实 CLI。用一次限深采集建立快照，搜索未展示的两个按钮。第一次点击 Move 后，原按钮向右移动自身宽度的 70%，由父级裁剪，原中心露出另一个按钮。点击 Remove 后，示例在原位置创建同名替代按钮。

- 原 Remove 引用返回 `NOT_FOUND`，仍能展开原记录。再次使用原 Move 引用时点击位置右移，重采得到的回调序列为 `move remove move`，底层按钮和替代按钮均未触发。重采与重启 App 后分别核对旧引用返回 `STALE_REF`。
- 通过 adb 转发直接连接两个版本的真实 SDK。连续两次采集得到相同局部编号，使用前一次采集 ID 定位返回 `STALE_REF`。取消定位后仍能使用当前采集，再建立另一连接抢占会话，沿用原采集 ID 定位被拒绝，重采后恢复。
- API 26 安装接入前的旧版示例，`find` 能找到 A15 递增按钮。按引用操作返回 `UNSUPPORTED` 和 `not_sent`，重采计数仍为 0。
- [编号回归](https://github.com/MimicHunterZ/MobileUse/blob/f5dbaf29324d04fe503ae399b64213d87102be3e/packages/mused/src/discovery-refs-find.test.ts#L104-L129)用构造的完整树模拟 [#38](https://github.com/MimicHunterZ/MobileUse/issues/38) 的同号节点，另覆盖页面与根重号。搜索保留原行为，目标或依赖的窗口根有编号冲突时仅阻止相关点击。

## Android 遮挡与多窗口验证

2026-12-16，在 `f5dbaf2` 的按引用点击基础上验证 [#42](https://github.com/MimicHunterZ/MobileUse/issues/42)。使用 [Debug 示例](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/TapAreaActivity.kt)和真实 CLI，读示例事件与回调顺序核对结果。坐标单位为当前方向的全屏 px。抽屉和搜索框用原生 View 复现 [#11](https://github.com/MimicHunterZ/MobileUse/issues/11) 的重叠关系，本轮未重新运行原应用。

> [!NOTE]
> 本节的 Dialog 阻断、PopupWindow 避让和焦点模态拒绝属于当时的实现。现行实现已移除窗口匹配，跨窗口场景照常发送一次，见 [#58](https://github.com/MimicHunterZ/MobileUse/issues/58)。

| 场景 | API 26，1080 × 1920 | API 37，1080 × 2400 |
|---|---|---|
| 状态栏与侧边覆盖 | 状态栏高 63，坐标 (450,75) 和 (450,139) 均命中遮挡层。按引用命中 (765,106) | 状态栏高 128，(450,75) 未到应用，(450,139) 命中遮挡层。按引用命中 (765,139) |
| Dialog | 屏幕 (540,928) 对应控件 (250,120) | 屏幕 (540,1232) 对应控件 (250,120) |
| 非焦点 PopupWindow | 屏幕 (320,626) 对应窗口 (320,126)，原拦截器收到按下与抬起 | 同左 |
| `adjustNothing` 下的软键盘 | LatinIME 上沿 1019，露出 5 px，命中 y=1016 | Gboard 上沿 1517，露出 5 px，命中 y=1514 |
| 抽屉和搜索框 | 用适配屏高的标题中心复现误触。按引用分别触发菜单和标题 | (727,263) 命中抽屉，(303,2236) 聚焦搜索框。按引用分别命中 (877,263) 和 (303,2176) |

弹出 Dialog 后，使用弹出前的底层引用返回 `NOT_HITTABLE`。非焦点 PopupWindow 出现时，同一底层控件的落点从 x=500 移至 x=820，弹窗关闭后回到 x=500。软键盘用 `dumpsys input` 独立读取实际触摸上沿，输入上沿数值让示例把目标移动到只露出 5 px 的位置。较低的另一个目标完全位于键盘下方，按引用返回 `NOT_HITTABLE`。普通 `dumpsys window` 在两端均缺少所需的触摸区域，设备后端改用 `dumpsys window -a`。

两端都能命中分离区域、四块遮挡之间的孔洞和禁用控件旁的 1 px 窄边。透明监听器、可穿透的视觉覆盖层、独立子按钮分别验证。滚动前旋转目标在视口外返回 `OFFSCREEN`，滚动后仍用原引用点击成功。早期实现对两个普通可点击 View 联合覆盖返回 `NOT_HITTABLE`，对仅有自定义监听器覆盖返回 `UNSUPPORTED`。这两项行为已由 [ADR 0012](../adr/0012-reference-tap-occlusion.md) 替代。各拒绝用例均核对发送状态、示例新增事件数和原引用的快照编号及文件路径。

### 引用选点耗时

以下测量来自 ADR 0012 调整前的实现。两台模拟器分别单独执行。在 `debug.mobileuse.perf=1` 下启动 `TapAreaActivity` 的 `areas` 页面，完整采集一次。按原引用依次点击 `under`、`split`、`hole`、`onePixel`、`listener`、`pass`，循环 5 次，每端 30 次。包含首次调用，核对所有回调及原快照编号。分位数按排序后向上取整的名次计算。

| 模拟器 | SDK 主线程选点 P50 / P95 | CLI 内部耗时 P50 / P95 | 含进程启动 P50 / P95 |
|---|---|---|---|
| API 26 | 0.979 / 1.316 ms | 120 / 139 ms | 189.652 / 207.161 ms |
| API 37 | 0.345 / 0.409 ms | 89 / 108 ms | 163.58 / 183.253 ms |

`MobileUsePerf` 的 `tap mainNs` 记录主线程执行 `ViewTap.prepare` 的时间。CLI 内部耗时读取 `meta.ms`。最右列从创建 CLI 进程计时至进程退出，包含 Node 启动、应用发现、窗口检查和 adb 输入。数据来自本机模拟器。

### 普通控件完全覆盖时的点击

按 [ADR 0012](../adr/0012-reference-tap-occlusion.md) 调整后，在 API 26、37 的 `TapAreaActivity` 增加导航栏对照。一次采集后，按“首页”文字及图标的原引用分别点击，落点为 (160,420) 和 (160,340)，两次都触发覆盖该项的透明兄弟层。点击“消息”文字触发父容器。另一个被完全覆盖且部分位于状态栏下的目标，点击位置仍在扣除状态栏后的有效区域。四条命令共记录四次按下，原搜索结果保持不变。

两个普通 View 联合覆盖时，点击原有效区域中心 (450,665)，由上层控件接收。监听器完整覆盖时，落点 (450,1145) 触发加载遮罩，底层回调没有执行。禁用控件所在位置收到按下，业务点击未触发。部分覆盖时仍优先选择露出的 1 px 窄边。完全被键盘或焦点模态窗口阻断仍拒绝发送。测试用示例日志独立核对，不依赖计划中的接收观测。

## Android 快照定位与选点验证

2026-12-16，按 [ADR 0013](../adr/0013-snapshot-target-resolution.md) 迁移 [#41](https://github.com/MimicHunterZ/MobileUse/issues/41) 和 [#42](https://github.com/MimicHunterZ/MobileUse/issues/42)。使用 API 26 和 37 模拟器，以真实 CLI 调用和示例回调核对结果。

- 从限深快照依次点击 First、Second、First。开启 `debug.mobileuse.perf=1`，SDK 的请求日志在三次点击及展开旧引用期间保持一条。快照文件逐字节不变。完整重采后日志增加一条，页面记录 `Calls First Second First`。仅声明读树的 `68634e8` 示例在 API 26 使用 A15，点击 (126,472) 后旧计数为 0，重采为 1。
- 点击 Move、Remove 后再次使用原 Remove 和 Move 的引用，落点分别与首次相同。回调为 `move remove replacement behind`。完整重采后旧引用均为 `STALE_REF`，用 Moved 的新引用点击右侧露出的区域，新增一次 `move`。旋转屏幕后在两端分别从 1080 × 1920、1080 × 2400 变为横屏，点击旧引用返回 `INVALID_ARGS`、`not_sent`，原竖屏记录仍可展开。
- 原生 View 复现状态栏下的中心遮挡、抽屉和搜索框。API 37 的 (450,75) 未触发应用事件，(450,139) 命中覆盖层，按引用落在 (765,139)。API 26 的引用落点为 (765,106)。分离区域、孔洞、禁用控件旁的 1 px 窄边、监听器和独立子动作均由回调核对。透明导航文字和图标都由兄弟层接收。加载遮罩完整覆盖时接收一次，底层未触发。
- 不重采时，焦点 Dialog 出现即阻断原窗口引用。API 26 的输入分发器扩展了模态触摸区域并修改标志，须向窗口管理器核对原始标志。非焦点 PopupWindow 出现后避开覆盖区，关闭后原引用恢复中心位置。两个窗口的控件均以实际按下、抬起和窗口局部坐标核对。键盘示例在应用内移动按钮后先重采，只有 5 px 露出时命中键盘上方第 3 px，键盘完整覆盖时返回 `NOT_HITTABLE`。现行实现已移除 Dialog 阻断和 PopupWindow 避让，见 [#58](https://github.com/MimicHunterZ/MobileUse/issues/58)。
- 旋转 25° 的按钮在滚动前为 `OFFSCREEN`。滚动后原引用仍为 `OFFSCREEN`。重采后按变换路径选点，避开覆盖至 x=610 的前景，由目标按钮接收。AndroidView 回挂验证无变换和变换后部分位于屏幕外两种布局，Compose 完整验收另见 [#43](https://github.com/MimicHunterZ/MobileUse/issues/43)。

### 快照采集与点击开销

在 `760fb6c` 与本轮 SDK 上使用相同的 `TapAreaActivity` 示例，均包含旋转按钮前的覆盖层。每端、每版分别完整采集 30 次。主线程时间读取 `MobileUsePerf` 的 `mainTotal`，帧大小读取 `frameBytes`，包含长度前缀。分位数按排序后向上取整的名次计算。

| 模拟器 | 基线主线程 P50 / P95（ms） | 新版主线程 P50 / P95（ms） | 基线 → 新版响应帧（字节） |
|---|---:|---:|---:|
| API 26 | 1.225 / 4.212 | 1.349 / 3.645 | 7,905 → 8,404 |
| API 37 | 0.985 / 1.417 | 1.174 / 2.250 | 7,507 → 8,006 |

点击计时另起一轮，按历史基线顺序各运行 30 次。末次完整采集后保留同一快照，核对每次 CLI 回执和全部回调，SDK 无新增请求。用相同完整快照和实际设备窗口记录，在独立 Node 进程调用 `SnapshotResolver.resolve` 和 `selectTapPoint`，对照每次真实落点。包含首次建索引，选点列包含 adb 单精度量化和位置复核。下表单位为 ms，列内为 P50 / P95。

| 模拟器 | 解析与选点 | 仅选点 | CLI 内部 | 含进程启动 |
|---|---:|---:|---:|---:|
| API 26 | 0.007 / 0.427 | 0.005 / 0.253 | 123 / 133 | 194.73 / 210.82 |
| API 37 | 0.010 / 0.495 | 0.007 / 0.290 | 101 / 109 | 175.65 / 190.97 |

该页面两端每帧增加 499 字节。解析与选点的首次耗时分别为 0.427、0.495 ms。进程内复测只计几何计算，CLI 还包含设备发现、窗口检查、通信与发送。该结果适用于此布局，复杂路径或大量重叠控件的开销取决于几何数据量。

## Compose 与 AndroidView 引用点击验证

2026-12-16，[#43](https://github.com/MimicHunterZ/MobileUse/issues/43)。在 `a42e7f5` 的快照定位与选点基础上，用[同一份示例](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ComposeTapActivity.kt)对照两版 Compose。版本从 APK 的 `META-INF` 核对。两版的 Material 均为 1.7.8，表中版本指 UI 和 Foundation。

| 宿主 | 版本与设备 | 采集差异 |
|---|---|---|
| Android Debug 示例 | 1.7.8，API 26、37 | 修饰符声明字段为 `pointerInputHandler`。 |
| 隔离示例 | 1.12.1，API 37 | 字段为 `pointerInputEventHandler`。两版共用同一份 Compose 采集器、核心和协议。 |

两版都能从 AndroidView 宿主取得 `getLayoutNode`。只识别手势处理器的声明，不分析处理函数。以下结果由真实 CLI 与示例记录的按下坐标和回调顺序核对。示例固定布局以 px 为单位，模拟器宽 1080 px。

- 一份快照连续点击按钮、自定义控件、原按钮文字、纯手势文字、卡片、收藏和导航文字。7 次按下产生 7 个预期回调，最后一次由透明兄弟层接收。开启 `debug.mobileuse.perf=1` 时 SDK 请求数在操作期间保持 1。搜索仍读到 Press 0，完整重采才读到 Press 2。
- (433,942) 触发无语义的前景指针处理器，后方引用命中 (735,942)。Compose 覆盖原生控件时，(450,1125) 触发 Compose，引用落点 (740,1125) 触发原生控件。原生控件在前时，(450,1305) 触发原生控件，后方引用命中 (730,1305)。清除父级语义后仍能点击内嵌 View。平移并旋转的 AndroidView 命中 (820,1540)。
- 未放置的文字未进入树。Item1 高 300 px，初始露出 50 px，落点 y=725。滚动 300 px 后，同一引用仍点 y=725，触发 Item2。原先视口外的 Item2 引用仍返回 `OFFSCREEN`。重采后原引用为 `STALE_REF`，Item1 的新引用命中 y=550。
- API 37 的导航栏上沿为 2337 px，键盘上沿为 1517 px。示例用系统报告的键盘上沿布置列表后重采，row115 的 y 范围为 1512–1643 px。露出的 5 px 内，y=1514 触发 row115。API 26 的键盘上沿为 1019 px，命中 y=1016。两端完全位于键盘下的 row116 都返回 `NOT_HITTABLE`，无新增按下事件。

隔离示例使用 Compose 1.12.1、API 37 编译平台和 Gradle 9.3.1，要求 AGP 9.1 以上。

## iOS 模拟器坐标点击接入验证

2026-12-17，基线 `105ddee`，Xcode 26.6。按 [#44](https://github.com/MimicHunterZ/MobileUse/issues/44) 运行双模拟器验收。测试脚本用 Python 调用 CLI，CLI 与守护进程的 `PATH` 仅提供 Node 和 xcrun。示例常规启动，加锁后先按设备点击，再限定应用。两端在旋转和连续输入期间保持 PID，复用同一份快照时仍能展开原引用。另一台模拟器没有新增回调。

| 单次实测，单位 ms | iOS 16.0 · iPhone 14 Pro | iOS 26.5 · iPhone 17 Pro |
|---|---:|---:|
| 指定手势时长 | 50 | 50 |
| 辅助程序已连接，从写入到收到抬起确认 | 51 | 55 |
| 首次 CLI 点击，仅指定设备锁 | 311 | 212 |
| 复用进程，限定应用，竖屏 / 横屏 | 221 / 241 | 217 / 206 |
| 强制结束空闲辅助进程后，下一次 CLI 点击 | 301 | 279 |
| 模拟器重启并重新启动示例后，首次 CLI 点击 | 590 | 1699 |

3 倍屏和偏移窗口下，竖屏与横屏 `rotation=90` 的 `300,570` px 均由示例窗口记录为屏幕位置 `100,190` pt。首次测试用手势识别器读到窗口原点，改用 UIKit 原始抬起事件独立核对。历史原型在 iOS 16 将横屏方向反转时，实际落在 `752,203` pt。正式辅助程序遇到旧方向或已过截止时间时未产生触摸。模拟器关闭并刷新设备列表后，CLI 返回 `DISCONNECTED` 和 `not_sent`。初次重启验收预设竖屏，iOS 26.5 恢复了横屏。改为读取重启后实际方向，复测两端均在同一屏幕坐标收到一次抬起。

另外用缺少辅助程序的隔离构建验证，CLI 返回 `UNSUPPORTED` 和 `not_sent`。在 iOS 16.0 的已连接辅助进程上设置 `--timeout 40ms`，CLI 返回 `TIMEOUT` 和 `unknown`，示例新增一次抬起，下一条点击仍只新增一次。

### 安装后的坐标点击

2026-12-17，在 Apple Silicon、macOS 26.5、Xcode 26.6、CoreSimulator 1051.55 上运行安装验收。四个工作区包经 `pnpm pack` 打包后，在临时目录离线执行 npm 安装，禁用安装脚本。安装后的 `mobileuse` 和 `mobileuse-indigo` 均可执行，后者的 Mach-O 最低部署版本为 15.6。用这份安装产物在 iOS 16.0、26.5 上通过上述双模拟器验收，包括辅助进程中断与模拟器重启后的真实触摸。macOS 15 的[云端运行记录](#模拟器连续点击开销)见下节。

### 模拟器连续点击开销

[首次云端安装验收](https://github.com/MimicHunterZ/MobileUse/actions/runs/49967702174)在 macOS 15.8.3、Xcode 26.0.1、CoreSimulator 1051.17.8 上完成。该环境的 iOS 18.5 和 26.0 模拟器在应用启动后仍可能报告方向 0。原实现每次通过 `simctl spawn` 启动一个查询进程，完整点击有两次准备检查和一次按下前检查。包含首次调用、辅助进程恢复和重启的十条 CLI 命令耗时为 2871–3969 ms。

2026-12-17 在 macOS 26.5、Xcode 26.6、iOS 26.5 模拟器上对照 `a990e63`。同一 Geometry 示例和落点，CLI 从安装产物启动，每次点击持续 50 ms。通过独立测试构建让每次屏幕检查都向 SpringBoard 查询方向，正常路径直接使用 CoreSimulator。两组分别核对 31 次抬起和实际坐标。下表为复用辅助程序后每项 10 次的中位数，单位为 ms。

| 操作 | 主屏直接读取，优化前 | 主屏直接读取，优化后 | SpringBoard 查询，优化前 | SpringBoard 查询，优化后 |
|---|---:|---:|---:|---:|
| 屏幕参数读取 | 0.9 | 0.8 | 308.7 | 1.2 |
| 辅助程序点击至回执 | 56.6 | 55.1 | 371.7 | 54.9 |
| CLI 仅指定设备锁 | 172.2 | 103.5 | 1077.8 | 103.1 |
| CLI 指定应用 | 222.9 | 100.3 | 1136.9 | 107.7 |

优化后两种路径首次点击分别为 442.2 和 547.8 ms。方向查询进程按需启动，后续逐次读取，保留三次检查。CLI 仅加载守护进程的客户端入口，协议包将 TypeBox 合并构建。已锁定模拟器的应用发现保留端口扫描，避免每次重新枚举设备。

## SwiftUI 引用点击

2026-12-17，Xcode 26.6，iPhone 14（iOS 16.0）与 iPhone 17 Pro（iOS 26.5）。测试每个场景采集一次，使用正式 CLI 和 Indigo HID，记录每次命令的屏幕落点、发送状态及应用累计回调的增量。场景内 PID 和快照编号保持不变。每版 39 次发送均返回 `sent`，另有一次仅含共享位置的引用返回 `UNSUPPORTED` 和 `not_sent`，随后可继续使用同一快照。

下表为 14 组区域对照，单位为 px。两版回调一致。联合覆盖仍发送一次，左右显式坐标各自验证上层按钮。iOS 16 两侧各 6 pt 的窄边均触发底层回调，与[独立 HID 实验](#可达区域与实际命中)一致，保留[旧 XCUITest 无回调记录](ios-validation.md#双版本快照报告)作对照。

| 目标 | 输入 | iOS 16.0 | iOS 26.5 | 新增回调 |
|---|---|---|---|---|
| 中央遮挡 | 引用 | 345,788 | 363,856 | 中央下方 |
| 边缘遮挡 | 引用 | 477,998 | 495,1066 | 边缘下方 |
| 四侧遮挡 | 引用 | 585,1418 | 603,1486 | 孔洞下方 |
| 窄边 | 引用 | 234,1911 | 252,1978 | 窄条下方 |
| 圆形遮挡 | 引用 | 443,1595 | 461,1662 | 圆形下方 |
| 联合覆盖 | 引用 | 585,1208 | 603,1276 | 右半 |
| 中央 | 坐标 | 585,788 | 603,856 | 中央 |
| 边缘 | 坐标 | 873,998 | 891,1066 | 边缘 |
| 联合左侧 | 坐标 | 405,1208 | 423,1276 | 左半 |
| 联合右侧 | 坐标 | 765,1208 | 783,1276 | 右半 |
| 孔洞左侧 | 坐标 | 315,1418 | 333,1486 | 左 |
| 圆心 | 坐标 | 585,1665 | 603,1732 | 圆心 |
| 左窄边 | 坐标 | 234,1911 | 252,1978 | 窄条下方 |
| 右窄边 | 坐标 | 936,1911 | 954,1978 | 窄条下方 |

菱形、奇偶环、非零环、三次曲线及水平滚动裁剪样例的上下层引用各自触发对应按钮。双椭圆中心坐标在奇偶填充下触发底层，在非零填充下触发上层。多层修饰的左对齐按钮与内部独立文字落点一致，外层 240 pt 宽度的中心落在按钮实际范围之外。

| 引用 | iOS 16.0 落点及回调 | iOS 26.5 落点及回调 |
|---|---|---|
| 父优先的子手势 | 585,754 父优先 | 603,821 父优先 |
| 同时识别的子手势 | 585,915 父同时、子点击 | 603,983 父同时、子点击 |
| 双击与单击互斥 | 585,1077 单击 | 603,1145 单击 |
| 嵌套宿主 inner | 585,944 outer、inner | 603,939 inner |
| 原生 star | 817,899 outer | 835,894 star |
| 外层 outer | 315,944 outer、inner | 333,939 inner |

混排页面上，outer 的落点在自身范围内且避开了 inner 和 star 的快照矩形，仍触发 inner。star 的落点在原生按钮内，iOS 16 由外层按钮接收。测试分别核对几何与实际回调，同时识别只核对新增回调及次数，顺序以应用记录为准。

## Flutter 双宿主引用点击

2026-12-17，Flutter 3.47.6、Android API 37、Xcode 26.6、iOS 16.0 和 26.5。验证 Flutter 输入时，Android 通过 adb 发送，iOS 模拟器通过 Indigo HID 发送。Flutter 应用自行记录业务回调，双引擎场景另记录按下事件的视图、指针和局部坐标。测试专用 Binding 在一次采集中触发宿主重新挂载，产品无需替换 Binding。

| 场景 | Android API 37 | iOS 16.0 | iOS 26.5 |
|---|---|---|---|
| 双引擎对照点，单位 px | (260,280)、(260,1480) | (300,456)、(300,1650) | (300,501)、(300,1719) |
| 两个引擎各自收到的局部逻辑坐标 | (99.05,106.67) | (100,105) | (100,105) |
| 自定义矩形仅露出左四分之一 | (304,354) | (315,399) | (333,444) |
| 列表中仅露出 14 个逻辑像素的按钮 | (540,1065) | (585,1212) | (603,1257) |

两个引擎首次按下时均为 pointer 1、viewId 0，原生挂载编号均为 0。B 被 C 替换后仍可展开 B 的旧记录，A 的旧引用继续触发 A。完整刷新后尝试使用旧 B 引用返回 `STALE_REF` 和 `not_sent`，新引用触发 C。应用回调依次为 A、B、A、C。另在两端复现同一视图移出窗口又挂回，旧回包返回 `TIMEOUT`，下一次采集成功。

卡片与“外层详情”文字均触发详情，“独立收藏”触发收藏，合并语义下的复选框触发勾选回调。部分遮挡时触发底层，透明导航层与加载遮罩完整覆盖时分别由对应覆盖层接收。按下后替换行的测试用例显式调度一帧，避免 Android 同帧交付按下和抬起。按下和抬起同点重算分别命中 row-0 和 row-1，语义编号 12 → 15，两行均无点击回调。原引用仍可展开 row-0，重采才出现 row-1。

Android 宿主横向放大两倍时，局部物理区间 [40.1,40.9) 过早取整会丢失目标。改为宿主变换后取整，屏幕 x=81 的单个有效像素收到点击。iOS 两版分别在竖屏和横屏触发旋转按钮，测试在完整重采后同时核对屏幕方向及布局，避免使用过渡帧。SwiftPM 运行双版本点击。CocoaPods 动态链接在 iOS 16.0、静态链接在 iOS 26.5 分别核对插件符号并通过 18 个设备回归场景。

## 长按时序与中断

2026-12-17，按 [#50](https://github.com/MimicHunterZ/MobileUse/issues/50) 从 [CLI](../../.agents/skills/mobileuse/references/longpress.md) 进入。Flutter 3.47.6 双端示例用指针事件时间戳计算按下至抬起的间隔，独立记录同一点的点击与长按回调。下表取一次完整验收的样本，单位为毫秒。普通点击只触发点击，800 毫秒和默认时长均只触发一次长按。

| 环境 | 引用长按 800 | 坐标长按默认时长 | 记录按下后等待 160 再终止 CLI | 按住 3000，命令超时 1500 |
|---|---:|---:|---|---|
| Android API 26 | 800 | 1000 | 1200，长按 | 3000，释放状态返回时未知 |
| Android API 37 | 816 | 1012 | 200，点击 | 1337，已确认抬起 |
| iOS 16.0 | 802 | 1000 | 178，点击 | 1491，已确认抬起 |
| iOS 26.5 | 802 | 1002 | 207，点击 | 1493，已确认抬起 |

取消测试请求按住 1200 毫秒。读到应用事件记录和关闭 CLI 连接需要时间。API 26 的同点滑动完整执行到抬起。四组测试中，取消和超时后均可用原快照的另一引用触发相邻按钮，按下至抬起期间没有插入其他输入。排队取消和排队超时均未增加按下记录。应用按下后重启，旧请求返回 `DISCONNECTED`，重新连接后旧引用返回 `STALE_REF`。

另在读取窗口时暂停 adb 子进程，或在读取屏幕时暂停 Indigo 辅助进程。释放原锁并重新加锁后恢复进程，四组均返回 `LOCK_REQUIRED` 和 `not_sent`。随后用新锁复用原引用执行 12 次 75 毫秒按压，每次各有一次按下、抬起和点击回调。

另在 API 26 暂停 `input help`，超过 500 毫秒命令预算后恢复。能力查询与手势在同一条 shell 命令时，超时后仍出现按下和长按回调。将查询移到最后一次屏幕检查后，返回 `TIMEOUT` 和 `not_sent`，应用没有收到触摸。

在 Android API 37 上交替执行 6 次按下后超时和 6 次正常按压，复用同一条 App 连接。每次结束后检查 `mobileuse-daemon`，连接关闭信号上残留的中断监听器和本次测试的 CLI 连接均为 0。

SwiftUI 互斥手势在同一位置先后执行普通点击、800 毫秒长按和 160 毫秒按压。iOS 16.0 仅在 800 毫秒时触发长按，另外两次没有回调。iOS 26.5 依次触发轻点、长按、轻点。普通点击与 800 毫秒长按的结果均与[独立 XCUITest 对照](ios-validation.md#历史-xcuitest-对照)一致。

## Android 与 Flutter 列表滑动

2026-12-17，Android 示例在 API 37 上对 View、Compose 和 Compose 内嵌 AndroidView 三组列表执行 `mobileuse swipe @ref up`。手指上移 450 px，每组只记录一次按下，子项收到取消，第二行 y 从 700 移到 400 px。滚动后点击第二行旧引用触发第三行回调，重采后点击新引用触发第二行回调。Compose 在 (500, 850) px 轻点、长按和横拖分别记录 `tap1`、`long1`、`cancel1` 后接 `drag1`。

Flutter 示例在同一点依次触发轻点、长按和横拖回调，再从列表项引用内向上滑动。重采得到的列表项位移在 Android API 26、iOS 16.0、iOS 26.5 上分别为 188、565、571 px，与 `ScrollEndNotification` 的偏移量乘以屏幕缩放系数相差不超过 1 px。两版 iOS 上，滚动后点击旧引用触发 `tap 2`，重采后点击原列表项的新引用触发 `tap 1`。

## iOS 模拟器滑动与滚动接管

2026-12-17，Xcode 26.6，iPhone 14 Pro（iOS 16.0，`6E8302AB-B62C-4556-9CD4-3CFB2B29E996`）与 iPhone 17（iOS 26.5，`CA0A7F43-A642-4849-BF05-F8DC8D632C9E`）。在竖屏模拟器上验证滑动。两个设备依次运行，避免多个守护进程同时连接同一个 SDK。

### 移动事件对照

在 16.0 的 [UIKit 示例](../../demos/ios/Sources/Host/Lifecycle.swift)中临时用 `UIWindow.sendEvent` 记录触摸阶段。连续用按下事件（类型 1）更新位置时，300 毫秒内只收到按下和抬起。将中间帧改为 `NSEventTypeLeftMouseDragged`（类型 6）后，从 (420, 1010) 到 (420, 620) px 的 300 毫秒轨迹收到按下、15 次移动和抬起，滚动手势进入 `began`。对同一路径用类型 1 缩短到 80 毫秒，仍只有按下和抬起。

在 26.5 上直接运行辅助程序，终点先构造移动事件再抬起时，5 次中有 4 次在进度达到 1 时移动事件构造返回空指针，辅助程序报错退出。改为只在中间位置构造移动事件、在终点抬起，连续 6 次收到 `sent`。

### 命令与应用结果

滑动验收从 SwiftUI 的 `scroll-drag` 中心向右滑 85 pt，再从同一点向上滑 95 pt，时长均为 300 毫秒。每次滑动后等待 550 毫秒，读取回调增量并完整重采首行“内容 0”的位置。两版横拖都只新增“横拖”，首行未动。下表对照纵拖结果。

| 输入方式 | iOS 16.0 | iOS 26.5 |
| --- | --- | --- |
| [历史 XCUITest](ios-validation.md#历史-xcuitest-对照) | 无新增回调，列表滚动 | 新增“纵拖”，列表未动 |
| 独立 HID 样本 | 新增“纵拖”，列表未动 | 无新增回调，首行 y 从 1901 到 1377 px |
| 本轮 `mobileuse swipe` | 无新增回调，首行 y 从 1864 到 1297 px | 无新增回调，首行 y 从 1901 到 1319 px |

调试时以类型 1 发送中间帧，16.0 新增“纵拖”，首行未动。26.5 的两次试验分别观察到首行从 1901 到 1325 px、无新增回调，以及首行不动、新增“纵拖”。验收逐次检查子视图回调与滚动位移，允许两者同时出现。

在 UIKit 的 `UIScrollView` 引用内向上滑动 700 毫秒，起止位置分别为 (419, 960) 和 (419, 720) px。两版滚动手势都进入 `began`，旧引用仍返回标记原位置 y = 900 px。完整重采后，16.0 的标记位于 691 px，26.5 位于 694 px。

两版另在滚动手势开始后分别终止 CLI、等待命令超时、强制解锁、用 `SIGKILL` 终止辅助程序。后三组依次返回 `TIMEOUT`、`LOCK_REQUIRED`、`DISCONNECTED`，均为 `delivery=unknown` 和 `release=confirmed`。26.5 在修复前强杀辅助程序后，新进程的首次点击未能切换开关。由新进程先补发抬起后，两版四组均可复用原快照的开关引用完成下一次点击，完整重采确认开关状态反转。

当时的旋转与重启验收在两版上先获取竖屏引用。转为横屏后按该引用滑动，均返回 `INVALID_ARGS` 和 `not_sent`。横屏按坐标从 (450, 420) 斜滑到 (300, 570) px，应用记录终点 (100, 190) pt。两台模拟器分别关机后请求返回 `DISCONNECTED`，重新启动并连接应用后，点击和长按均通过。

## 设备按键与快照隔离

> 现行行为见[按键命令](../../.agents/skills/mobileuse/references/key.md)、[在线查询](../../.agents/skills/mobileuse/references/tree.md#引用与恢复)和 [iOS 会话验收](ios-validation.md#设备隔离生命周期与-uikit-验收)。

以下为 2026-12-18 的历史结果，按键由 CLI 发送，用前台窗口、重新采集的文本和提交回调核对。当时 `find` 和 `tree @ref` 可读取已有快照。

| 环境 | 操作与结果 |
|---|---|
| Android API 26、37 | DELETE 将 `Draft` 改为 `Draf`，ENTER 记录一次 `submit:Draf`。重采前原引用仍显示 `Draft`。BACK 关闭对话框，底层页面保留。HOME 后仍可读取连接未断开的旧记录。 |
| iOS 16.0、26.5 | 两台模拟器同时聚焦 `Edited`。向 16.0 发送 DELETE 后变为 `Edite`，同时向 26.5 发送 ENTER 后记录 `Submitted Edited`。两端均在退格后提交了 `Edite`。HOME 后两端的 `foreground` 变为 `false`，限定应用的 DELETE 返回 `APP_NOT_FOREGROUND`。后台和重新进入前台后都能展开原引用。 |

在 API 37 上按 HOME 后等待 16 秒，后台与回到前台时的 `find --id input_user` 都与切换前完全相同。进程 PID 保持不变，恢复后用旧引用点击成功。iOS 16.0 和 26.5 分别在后台挂起宿主 16 秒，原引用和搜索结果均保留。后台完整刷新返回 `APP_NOT_FOREGROUND`。原先 `mobileuse-daemon` 在前台检查前作废旧快照，随后展开旧引用会返回 `STALE_REF`。

将旧快照的作废时机推迟到发出采集请求后，Android API 26、37 和 iOS 16.0、26.5 在后台拒绝刷新后，原引用、搜索结果和快照文件均保持不变。回到前台仍可使用同一引用，重新采集后旧引用失效。

两版 iOS 还用窗口示例验证了另一个顺序。应用保持前台并隐藏全部窗口，原引用仍能展开。完整刷新时 SDK 收到请求并返回 `APP_NOT_FOREGROUND`（`No visible foreground application windows`），随后旧引用返回 `STALE_REF`。

另在两台 Android 模拟器的 `mobileuse apps` 均为空时，启动系统设置并分别持锁并发发送 HOME。`dumpsys window` 的 `mCurrentFocus` 从设置应用分别切换到 Launcher3 和 Nexus Launcher。

同一台 API 26 模拟器先后采集 Flutter 示例的 `form` 和原生示例的 `keys` 页面。原生应用在前台时，限定 Flutter 应用的 DELETE 返回 `APP_NOT_FOREGROUND`。仅持锁发送 DELETE、再限定原生应用发送 HOME，两个应用的原引用都能展开，子树和快照路径保持不变。终止并重新启动原生应用后，仅其旧引用失效，预置文本保持 `Draft`，Flutter 原引用仍可展开。

## 拖动时序与中断

Flutter 拖动验收在同一份快照上从 Source 拖到 Destination。按下后等待 800 毫秒，移动 400 毫秒，停留 300 毫秒。下表是应用收到的单次事件时间差，单位为毫秒。首次移动包含第一帧的等待。

| 环境 | 按下到首次移动 | 最后移动到抬起 | 按下到抬起 |
|---|---:|---:|---:|
| Android API 26 | 824 | 305 | 1509 |
| Android API 37 | 825 | 302 | 1511 |
| iOS 16.0 | 818 | 301 | 1514 |
| iOS 26.5 | 819 | 302 | 1506 |

四个环境都收到长按拖动回调，立即拖动时收到普通拖动回调。1 毫秒拖动均收到移动事件。起点等待和移动期间分别终止 CLI，终点停留期间触发超时，应用均收到抬起。随后可复用原引用，完整重采后用旧终点引用返回 `STALE_REF`。

iOS 16.0 上按剩余时长缩短最后一帧时，终点移动事件构造失败，手指在上一帧抬起。直接调用本机 SimulatorKit 构造连续移动事件，间隔 0 至 12 毫秒的样本返回空指针。保留完整帧间隔后，两版均能在终点停留。滑动的终点仍由抬起事件携带。

在 API 37 上另用 `SIGSTOP` 暂停已开始移动的 `MobileUseDrag`，终止 CLI 并排队点击。等待 1.9 秒，超过指定的 1.6 秒移动时长，点击仍在排队。用 `SIGCONT` 恢复后，抬起位置与暂停前最后一个移动事件一致，随后应用才收到新的按下。
