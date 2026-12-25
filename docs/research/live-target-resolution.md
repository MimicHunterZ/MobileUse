# 按引用操作前实时查询控件

> 下文的基线代码和方案评估以 `d6abfcb` 为准。现行契约见 [ADR 0017](../adr/0017-session-node-references.md)，引用按会话管理，无法确认原节点时停止引用输入。运行机制见[实时节点查询](../architecture/live-node-queries.md)。

早期方案建议保留递增 `@ref` 和当时的快照有效期，把**输入前查询原控件的当前可触摸区域**作为所有引用手势的共同目标。最直接的收益是原控件移动后仍能操作、控件移除后可以停止发送。SwiftUI 的默认调试记录中暂未找到覆盖全部节点的实例标识，列表又可能在原对象上换绑数据。当时直接移除快照定位会缩小可操作范围。

本文记录 2026-12-19 在 `d6abfcb` 上的调研和独立实验。当时的输入与源码定位契约分别见 [ADR 0013](../adr/0013-snapshot-target-resolution.md) 和 [ADR 0015](../adr/0015-source-location-evidence.md)。[实时定位 #57](https://github.com/MimicHunterZ/MobileUse/issues/57) 与[业务数据身份 #55](https://github.com/MimicHunterZ/MobileUse/issues/55) 可独立验证。

## 编号与目标

`d6abfcb` 的 `RefSpace` 先检查连接和本次采集的编号范围，再按 `localId = ref - base + 1` 还原 SDK 局部编号。当时 `SnapshotStore.locateTarget` 向 `locate` 和 `eval` 提供 `generation + localId` 和提交前的有效性检查。完整采集开始后原引用整体过期，单个控件消失时仍可查阅原树。现行 [RefSpace](../../packages/mobileuse-daemon/src/snapshot/ref-space.ts) 按 SDK 会话维护双向映射。

[Android 注册表](../../sdk/android/mobileuse-core/src/main/kotlin/io/github/mimichunterz/mobileuse/core/NodeRegistry.kt) 按实例身份比较弱引用，[iOS 注册表](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift) 用 `ObjectIdentifier` 索引并复核原对象。两端也能登记虚拟节点句柄。把地址或哈希暴露给 CLI 仍需保留会话、对象存活和挂载检查。重建和换绑时的引用规则已由 [ADR 0017](../adr/0017-session-node-references.md#引用与身份) 确定。

| 目标 | 调研时的依据 | 当时提出的实时查询要求 |
|---|---|---|
| Android View、UIKit | [Android 旧实现](ui-input.md#android-view-引用点击接入验证)跟随移动、拒绝同名替换，[UIKit 原型](ui-input.md#从快照重新定位)核对弱引用与原始标识 | 核对原窗口与有效挂载，重读变换、裁剪和遮挡。原生无障碍元素和适配器虚拟子项需分别验证 |
| Compose | [`ComposeNodeHandle`](../../sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeProvider.kt) 弱持有宿主和布局对象，检查放置、停用和语义编号 | 重新确认当前动作归属和可触摸区域。已有 [LazyColumn 实验](ui-input.md#从快照重新定位)中，布局对象、语义编号和矩形相同，回调从第 0 项变成第 100 项 |
| SwiftUI | [`SwiftUINodeHandle`](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift) 持有宿主弱引用和源码记录，注册时使用树路径 | 需要能随目标移动且在重建时失效的标记。标记作用域和嵌套节点是主要缺口 |
| Flutter | [现有采集](../architecture/flutter.md)按引擎返回节点和源码资料 | 在 Dart 保存原 Element 的弱引用，结合引擎、挂载、当前绘制对象及裁剪复核 |

## SwiftUI

### 调试记录与实验标记

使用 Xcode 26.6、Swift 6.3.3，最低部署目标 iOS 15.0。在 iOS 16.0 和 26.5 模拟器分别运行独立 SwiftPM Debug 应用，复制该提交的 iOS SDK 源码，在同一 `UIHostingController` 中放置 8 个按钮。每组依次记录初始状态、重复读取、水平移动、切换分支并重排、删除并新增一行、恢复初始行顺序。每次调用 [`MobileUseUIKit.getTree`](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift) 取得临时树，不经过守护进程的快照发布。

- 调研时默认的 `SWIFTUI_VIEW_DEBUG=63` 下，`_ViewDebug.Data` 反射得到 `data` 与 `childData`，属性包括类型、值、位置、大小、变换和环境。将掩码改为 511 后，两版多出 `phase` 与 `layoutComputer`，仅 16.0 读到 `displayList`。本例标记组中所有可见的 `phase` 值均为 0。两版均未从这些字段取得通用的按钮实例编号。
- 根据 Apple 对 [SwiftUI 身份和状态寿命](https://developer.apple.com/videos/play/wwdc2021/10022/)的说明，实验修饰器用 `@State` 保存 UUID，经 [`markSource`](../../sdk/ios/Sources/MobileUseUIKit/SourceLocation.swift) 的环境传递机制让 SDK 读到标记。实验借用源码文件字段传值，正式方案应将身份与源码证据分开。对照组不加标记，两版各 6 个状态中，按可见内容和几何排序后，按钮与文字的角色、简名、文案及矩形均一致。
- 另用现有 [`MarkViews`](../../sdk/ios/locate/Sources/MarkViews/main.swift) 处理输入文件，仅在生成副本中把按钮的源码标记函数换成实验修饰器。验证了当前插入位置的影响。这个实验没有改变宿主源文件或 SDK 的正式构建。

| 场景 | 两版结果 |
|---|---|
| 水平移动 100 pt | 原标记不变，新位置触发原按钮 |
| 两个同名按钮按数据 ID 重排 | `ForEach([1, 2], id: \.self)` 调整为 `[2, 1]` 后标记跟随数据移动。移除 1 后，旧标记消失，重新插入 1 得到新标记 |
| 按下标重排 | 两个位置的标记都不变，原首行对应的回调变成第 2 项 |
| 两个同名条件分支 | 同一宿主、路径、局部编号、矩形和文案均可相同。原标记消失，旧坐标触发新分支 |
| 改变 [`.id(...)`](https://developer.apple.com/documentation/swiftui/view/id%28_%3A%29) | 标记放在 `.id` 内层时随目标重建。现有工具包裹完整表达式，`Button(...).id(...)` 的外层标记保留，遗漏内部重建 |
| 同一标记对应多个记录 | 16.0 每个按钮标记由 25–26 个节点继承，26.5 为 48–49 个。按标记和按钮角色可在本例唯一匹配，文字、修饰器、组合手势等任意子节点仍需独立依据 |

### 真实引用和触摸回调

每台模拟器独立运行 `mobileuse`，连续完整采集两次，让对外引用与局部编号不同。第二轮采集后，查询第一轮的原首行引用返回 `STALE_REF`。用第二次采集的 `Move` 引用触发重排。实验应用在重排后另取一份进程内临时树，脚本通过 `mobileuse locate` 读取第二次采集的标记，再在临时树中按标记和角色查找唯一按钮。先用现有 `mobileuse tap @ref` 作对照，再用 `mobileuse tap x,y --app …` 点击新位置，核对应用记录的回调。两次点击都走 Indigo，列表行的回调只记录结果。

| 系统 | 重排前第一行的引用 | 冻结坐标与回调 | 按标记重读的坐标与回调 |
|---|---|---|---|
| iOS 16.0 | `@365`，SDK 编号 130 | (210, 903) px → `key-2` | (210, 1034) px → `key-1` |
| iOS 26.5 | `@584`，SDK 编号 164 | (223, 941) px → `key-2` | (224, 1071) px → `key-1` |

两版的 `tree @ref` 均仍返回 `snap_02`，主动完整采集后为 `snap_03`，再查旧引用返回 `STALE_REF`。实验用编号和标记关联到新位置，当时的引用手势仍使用旧坐标。

手工标记组中，应用内完整 `getTree` 的第 2–6 次耗时中位数在 iOS 16.0 为 11.00 ms，在 26.5 为 15.00 ms。计时包括 SDK 遍历、挂载和遮挡处理，未含 RPC、查询标记和注入。当时建议单独测量按目标查询及重读所属宿主的成本。现行[手势定位](../architecture/live-node-queries.md)读取完整树，以保留裁剪和遮挡证据。

## Flutter

Dart 端保存原 `Element` 的弱引用后，可以在操作前按原对象查询最近一帧的几何。

### 节点身份

`d6abfcb` 的 Dart 采集器按 `Element` 前序编号，通过 [`findRenderObject()`](https://api.flutter.dev/flutter/widgets/Element/findRenderObject.html) 读取自身或后代的绘制对象。多个包装节点可共享一个 `RenderBox`，同一包装节点也可换掉绘制子树。采集器按独立语义边界和最近的本地 Widget 分配动作，部分滚动语义没有独立的 `Element`。[语义编号](https://api.flutter.dev/flutter/semantics/SemanticsNode/id.html)只在对应语义节点挂载期间有效。应绑定引用指向的 `Element`，查询时再取当前绘制对象。

[Android](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/FlutterProvider.kt) 和 [iOS](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/FlutterProvider.swift) 的 `FlutterNodeHandle` 当时已保存宿主弱引用、Dart 局部编号和源码位置表。两个平台的 `target` 都指向宿主，Dart 通道当时只处理 `snapshot`。原方案建议沿用 `SnapshotStore.locateTarget` 的 `generation + localId` 查 SDK 句柄，在请求和回包时复核原宿主、引擎、UI isolate、视图和挂载代次。Dart 端按 `generation` 隔离 `Dart 局部编号 → WeakReference<Element>`，实时查询按原表取回对象，避免按新树前序号重找。

现行 [Dart 采集器](../../sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart#L50-L58)为存活的 `Element` 复用编号并保留弱引用。[双引擎验收](../../e2e/flutter/catalog.e2e.ts#L581-L598)要求重建一个引擎后，另一引擎的引用仍可定位。对重建前的旧目标执行 `locate` 返回 `STALE_REF` 或 `NOT_HITTABLE`。

### 离线实验

MobileUse `d6abfcb`，Flutter 3.47.6（`5fc346839b5`），Dart 3.13.5。临时工程以本地路径依赖 `mobileuse_flutter`，执行 `flutter pub get --offline` 和 `flutter test --no-pub test/live_target_test.dart`，12 项通过。每次调用 `captureSnapshotForTest(usePoints: true, flat: true)` 后，同帧独立遍历 `rootElement`，核对节点总数、前序编号、父编号和类型。跨帧按弱引用取原对象，以 `identical` 核验身份，用 `tester.tapAt` 检查实际回调。下表编号仅指各次 Dart 采集的局部编号，坐标为逻辑像素。

| 场景 | 观测 |
|---|---|
| 移动与同名替换 | `Positioned` 中的 `GestureDetector` 从 x=20 移到 220，原对象随之移动，4 个 Element 共用同一绘制对象。移除一帧后用相同文字、位置和 `ValueKey('slot')` 重建，编号仍为 18，旧对象已卸载。 |
| 同一控件换绑 | 同类型同 key 重建只换回调，原 Element、RenderBox、语义节点和该节点的采集字段都相同，回调从 A 变为 B。另一次只修改闭包读取的变量，整张节点表相同，结果仍从 A 变为 B。 |
| 两行重排，无 key | `ListView.builder` 中两行同名，行高 64，顺序从 A、B 改成 B、A。原首行的 Element 和 RenderBox 留在 y=0，点击得到 B。 |
| 相同重排，按数据设置 `ValueKey` | 仅加 key 时原首行卸载。再提供 `findChildIndexCallback` 返回新下标时，原对象移到 y=64，编号从 41 变为 55，点击得到 A。 |
| 滚动与裁剪 | DPR 为 2，首行高 64，滚动 48 后范围为 `y ∈ [−48, 16)`，像素坐标为 `[−96, 32)`。旧中心 y=32 点到下一行，当前完整矩形中心 y=−16 已越界，可见区中心 y=8 点到原行。 |
| 生命周期与显示 | `GlobalKey` 同帧换父期间观察到 `mounted=true` 且 `debugIsActive=false`，帧末原对象恢复。外层组件改用 `Padding` 包裹时，原 Element 保留，绘制对象从 `RenderConstrainedBox` 换成 `RenderPadding`。 |
| 隐藏与缓存 | `Offstage` 隐藏后矩形不变，点击无回调。80 行列表从 0 滚到 2048 再返回，关闭保活时首行重建，显式 `KeepAlive` 时原对象仍在缓存中且 `attached=true`，离屏期间变换矩阵全零，返回后复用。 |

重排实验保留列表[默认语义包装](https://api.flutter.dev/flutter/widgets/SliverChildBuilderDelegate/addSemanticIndexes.html)。本例实际持有 `click` 的是 `IndexedSemantics`，行内 `GestureDetector` 的动作列表为空，设置的业务 key 只在后者的 `testId` 上可见。实验跟踪前者。是否复用取决于 [`Widget.canUpdate`](https://api.flutter.dev/flutter/widgets/Widget/canUpdate.html) 和[列表下标映射](https://api.flutter.dev/flutter/widgets/ListView/ListView.builder.html)。确认原业务记录还需要可复核的数据标识。

### 查询条件

- 在[帧结束](https://api.flutter.dev/flutter/widgets/WidgetsBinding/drawFrame.html)后区分[暂时失活](https://api.flutter.dev/flutter/widgets/Element/deactivate.html)与卸载。[弱引用](https://api.dart.dev/dart-core/WeakReference-class.html)已空、原对象已卸载或宿主挂载代次改变时，停止本次定位。保留原快照供查询，不按同名、同 key 或同坐标改绑。
- 对当前活跃节点重新检查 `RenderBox.attached`、布局和变换。[变换矩阵](https://api.flutter.dev/flutter/rendering/RenderObject/getTransformTo.html)可能在[隐藏](https://api.flutter.dev/flutter/widgets/Offstage-class.html)时仍有效，也可能在[保活缓存](https://api.flutter.dev/flutter/rendering/RenderSliverMultiBoxAdaptor/applyPaintTransform.html)中全零。应重算祖先裁剪、隐藏和相关遮挡，按[双宿主映射](../architecture/flutter.md)转换到屏幕空间。仅刷新目标矩形会遗漏这些变化。

实测覆盖单视图 Dart 采集与 Flutter 测试事件。原生通道往返、引擎或 isolate 更换、PlatformView 混排、设备输入时序与端到端耗时待验证。

## 早期命令方案

以下为仅替换手势定位来源的方案。后续讨论扩大到实时搜索、实时子树和会话引用，放弃了下述继续从快照搜索和在控件销毁后查询来源的做法。

1. **让引用的含义保持一致。** `tree @ref` 与已有快照上的 `find` 查阅这次记录。`locate` 每次已通过 SDK 查询，保留原调用位置或按原对象取证，来源只描述证据。按当时的方案，SwiftUI 切换分支后仍可查原行，Flutter 引擎重建后仍可查先前的 Widget。`eval @ref` 需要原实例。
2. **所有引用手势共用一个定位入口。** 每个手势在按下前集中请求涉及的目标，拖动同时解析两端。SDK 复核身份并返回当前几何，`mobileuse-daemon` 继续[统一选点](../architecture/ui-input.md)和发送。显式坐标保持原样。实时查询无法确认原控件时建议停止发送并说明原因，禁止按旧坐标、文字或相似节点自动重试。原快照与其他目标仍可使用。
3. **先验证可操作范围。** 以现有可点击节点为基线，优先检查无标记 SwiftUI、嵌套手势、懒加载与 Flutter 混排。比较实际命中、误点、原本可点而被拒绝的数量、每次操作耗时及减少的完整采集次数。查询完成到按下仍有时间差。当前实验支持跟踪部分控件的生命周期，涉及特定业务数据时仍需单独核对绑定。

若默认接入下仍有节点无法找回，需要在增加 Debug 构建标记、缩小可操作范围与保留现行行为之间做取舍。验证完成前建议维持 [ADR 0013](../adr/0013-snapshot-target-resolution.md) 的现行行为。

## SwiftUI 仅链接 Debug SDK 的复验

[AttributeGraph 单次采集与身份实验](swiftui-attributegraph.md)针对修饰器换号和列表复用，现行方案见 [ADR 0018](../adr/0018-swiftui-attributegraph-identity.md)。本节保留早期绘制项与布局对象方案的选型依据。

**无额外宿主配置可以跟踪部分原控件，尚未找到覆盖所有 SwiftUI 节点的实例标识。** 本节按 `tree @ref`、`find`、引用手势与 `locate` 均查询当前界面评估。沿用短编号需要单独确认原实例。Apple 将[视图身份与值的变化](https://developer.apple.com/videos/play/wwdc2021/10022/)分开，同一源码调用可以生成多行，原地改变 [`.id`](https://developer.apple.com/documentation/swiftui/view/id%28_%3A%29) 也会重置身份。

### 运行时证据

2026-12-20，`d6abfcb`，Xcode 26.6、Swift 6.3.3，部署目标 iOS 15.0。两台模拟器各运行两组独立应用。默认组直接链接 SDK，对照组仅在临时 SDK 副本的 [`+load`](../../sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m) 中把默认掩码从 63 改为 511。两组均未加启动参数、源码标记或编译插件。`.id` 仅用于触发重建。另设独立页面由 `@State` 回调报告生命周期，匹配过程不使用该值。

两页分别有 11、17 个 [SDK 已报告动作](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift)的 SwiftUI 节点。对每种字段，收集动作节点及其后代上的非空标识集合，按原宿主和集合相等查找，前后都唯一才接受。类实例使用独立的 [`NodeRegistry`](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift) 跨帧复核弱引用与 `===`，避免[地址复用](https://developer.apple.com/documentation/swift/objectidentifier)。表中两数依次为 **初次唯一的节点数 / 移动或更新内容后仍匹配原目标的节点数**，每版分母均为 28。替换、删除和重排另测。

| 字段 | iOS 16.0 | iOS 26.5 |
|---|---:|---:|
| 默认，`AccessibilityAttachmentModifier.storage` | 22 / 4 | 22 / 4 |
| 默认，`EnvironmentValues._plist.elements` 的对象 | 17 / 15 | 12 / 9 |
| 默认，`StyledTextContentView.text` 的绘制对象 | 20 / 16 | 20 / 16 |
| 511，`displayList.items[].identity.value` | 24 / 24 | 无记录 |
| 511，`layoutComputer.box` | 仅根记录有 `engine` | 24 / 24 |

- 默认组按绘制对象找回移动 100 pt 的按钮及按数据 ID 重排的 [`ForEach`](https://developer.apple.com/documentation/swiftui/foreach) 行。改标题后绘制对象变化，本例仍可按环境对象找到按钮。改前景色时两类对象都变化。[原生挂载](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIMounts.swift)的 `UITextField` 移动后复用，换 `.id` 后更换。VoiceOver 关闭时遍历全部 UIKit 视图的[无障碍容器](https://developer.apple.com/documentation/uikit/uiaccessibilitycontainer)及可用的 `automationElements`，两版均未返回独立按钮对象。
- 对照组分别按绘制项编号和布局对象识别。两组均拒绝同位置同名分支替换、`.id` 改变又恢复、删除一帧后以同一数据 ID 重插的旧目标。4 次运行共 80 帧、78 次 Indigo 点击，其中 30 次由旧目标匹配当前节点后按新坐标点击，回调全部符合预期，其余为独立对照。使用 `mobileuse tap x,y` 核验回调，未修改引用命令。
- **绘制与控件生命周期有差异。** 仅改变按钮内部文字的 `.id`，外层按钮仍在，两版 511 组的候选集合均改变。连续两个 `.onTapGesture` 和点击加 [`.simultaneousGesture`](https://developer.apple.com/documentation/swiftui/view/simultaneousgesture%28_%3Aincluding%3A%29) 各有两个动作节点共享同一组标识。后者点击一次触发两个回调。首屏全部 SwiftUI 记录按类型简名和五种可用字段的集合一并比较，511 组单帧具有非空且唯一组合的仅 252/293、280/453。该数只衡量单帧区分能力。

### 源码调用行与实例身份

| 路线 | 核对结果 |
|---|---|
| [SimAgentationPlus](https://github.com/lcandy2/sim-agentation#simagentationplus-sdk) | [`.simTag()`](https://github.com/lcandy2/sim-agentation/blob/71b12c228a70fab552529fbcc4313b5543aa1c3c/Sources/SimAgentationPlus/SimAgentation.swift#L35-L38) 手工记录 `#fileID`、`#line`。[修饰器](https://github.com/lcandy2/sim-agentation/blob/71b12c228a70fab552529fbcc4313b5543aa1c3c/Sources/SimAgentationPlus/Tags.swift#L53-L66)用 `@State UUID` 登记几何并在消失时移除。可借鉴分开保存来源与生命周期，仍需逐处添加标记。 |
| [Agentation-iOS](https://github.com/mearnest-dev/agentation-ios/blob/6275c119bb0188b5860aa796feeffbaf508d8b0f/Sources/Agentation/SwiftUI/View%2BAgentation.swift#L39-L66) | `.agentationSource()` 在背景放入透明 `UIView`，记录修饰器所在行，按[点与矩形包含关系](https://github.com/mearnest-dev/agentation-ios/blob/6275c119bb0188b5860aa796feeffbaf508d8b0f/Sources/Agentation/Capture/TagRegistry.swift#L46-L52)选标记。另有[开启无障碍自动化](https://github.com/mearnest-dev/agentation-ios/blob/6275c119bb0188b5860aa796feeffbaf508d8b0f/Sources/Agentation/Capture/AccessibilityActivator.swift#L12-L33)的代码，本次未改变系统设置。 |
| [Element](https://github.com/gokbeyinac/element/blob/54dd6485e6fa1cb40c46a76f8c76d8ecea11f446/app/Element/Services/iOS/SimulatorService.swift#L76-L82) | 通过模拟器无障碍信息在本机[按标识、类型和文字搜索 Swift 文件](https://github.com/gokbeyinac/element/blob/54dd6485e6fa1cb40c46a76f8c76d8ecea11f446/app/Element/Services/iOS/SwiftSourceMapper.swift#L39-L117)。`findSource` 按置信度排序后取首条，[调用方](https://github.com/gokbeyinac/element/blob/54dd6485e6fa1cb40c46a76f8c76d8ecea11f446/app/Element/Services/iOS/iOSInspectorService.swift#L219-L222)读取一个位置。适合提示源码候选，不用于重绑引用。 |
| [SimDeck](https://github.com/NativeScript/SimDeck/blob/28f101cdeaeff0ec8e1be8bd3c5aab572b980f16/packages/inspector-agent/Sources/SimDeckInspectorAgent/SwiftUIViewTreeSnapshotter.swift#L227-L253) | SwiftUI 节点编号优先使用显式标识，否则使用路径。[列表路径含下标](https://github.com/NativeScript/SimDeck/blob/28f101cdeaeff0ec8e1be8bd3c5aab572b980f16/packages/inspector-agent/Sources/SimDeckInspectorAgent/SwiftUIViewTreeSnapshotter.swift#L134-L147)，重排后按路径会指向另一行。 |
| [Xcode Preview](https://developer.apple.com/documentation/xcode/interacting-with-previews-in-the-canvas) | 画布选择模式能高亮代码。[共享构建产物](https://developer.apple.com/documentation/xcode/understanding-build-product-layout-changes)仍有独立的预览执行入口。[生成代码示例](https://gist.github.com/engali94/a41d5f974605750fd18d37f070bc8223)显式传入 `__designTimeSelection` 的字符串标识，[Xcode 16 实验](https://onee.me/zh/blog/how-new-xcode-swiftui-preview-works-under-the-hood/)展示预览副本和字面量替换。本机 `SwiftUI.swiftinterface` 第 12263–12265 行要求调用者传标识，普通 SwiftPM 实验应用的符号表未引用该函数。 |

另试了两条免改业务文件的路线。直接对 Debug 产物做[符号化](https://developer.apple.com/documentation/xcode/adding-identifiable-symbol-names-to-a-crash-report)，`atos` 能查到 `Screen.body` 在第 39 行，两个分支的动作闭包在第 45、47 行，列表两行共用第 51 行的闭包。默认调试记录缺少从单个节点选定这些指令地址的依据。

利用 Swift [结果构建器](https://github.com/swiftlang/swift-evolution/blob/main/proposals/0289-result-builders.md)的 `buildExpression` 重载，在独立模块中把默认文件、行列传给 [`markSource`](../../sdk/ios/Sources/MobileUseUIKit/SourceLocation.swift)。页面仅导入 SwiftUI。单独链接模块未得到位置。增加 Debug 编译参数 `-Xfrontend -import-module -Xfrontend Hook` 后，无需生成文件副本，两版每帧 5 个按钮有 4 个读到位置，同名分支分别指向 13、15 行，两条列表记录均指向 18 行。只有具体的 `Text`、`Button<Text>` 重载生效，`Text.padding()` 和 `Button.id(...)` 均未命中。改动重载解析还需评估对宿主类型推断的影响。

首轮优先使用 SDK 内部的绘制项和布局对象，保持宿主现有链接步骤。候选冲突或消失时停止按旧引用操作。源码行继续使用[可选 VFS 插桩](../../sdk/ios/README.md#swiftui-与-interface-builder)，暂不增加生命周期插桩。下节记录掩码对采集耗时的影响。懒加载、动画与[真实应用中的误识别](https://github.com/MimicHunterZ/MobileUse/issues/61)另行评估。

复现包 `swiftui-runtime-identity.zip` 中，`verify.py` 复核跨帧匹配与实际回调，`raw/verified.json` 汇总数据，`AutoSource/check.py` 复核编译器选中的重载与 SDK 返回的源码位置。

### 源码位置的覆盖范围与采集耗时

**24/28 统计跨更新识别，28 个样例均未启用正式的源码打标。** 当前 [SwiftUI 源码定位](../../sdk/ios/README.md#swiftui-与-interface-builder)需在构建时为选定文件生成 VFS 副本。[工具](../../sdk/ios/locate/Sources/MarkViews/main.swift)标记 `body` 或显式 `@ViewBuilder` 内独立的构造表达式及修饰链。变量和工厂调用可能没有独立位置，子节点也可能继承外层调用。[同名按钮验收](../../e2e/ios/locate.e2e.ts#L35-L46)核对两个按钮分别位于[第 10、13 行](../../demos/ios/Sources/Host/SwiftUISample.swift#L10-L13)。

另一个[分支切换示例](../../demos/ios/Sources/Host/Locate.swift#L12-L17)会在原位置重建同名文字。`d6abfcb` 上切换后旧引用仍返回第 14 行，重新采集才读到第 12 行。[现行验收](../../e2e/ios/locate.e2e.ts#L49-L85)要求旧引用的 `locate`、`tree` 和 `tap` 均返回 `NOT_HITTABLE`，点击未发送。新引用定位到第 12 行。列表重排后第 1 项保留原引用，两项仍共用第 17 行。

在 `d6abfcb` 上，`tree @ref` 展开已有快照，`find` 仅在缺少有效快照时采集，引用手势使用快照几何，`locate` 向 SDK 查询采集时保存的标记。

按[现行查询规则](../architecture/live-node-queries.md)，`tree @ref` 和 `find` 每次都重新采集，引用手势按当前几何选点。iOS [处理 `ui.locate`](../../sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift) 时复核原节点。SwiftUI 的 `resolution=snapshot` 表示使用本次复核时取得的[源码标记](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L732-L746)。确认原节点但缺少标记时返回 `unavailable`。

`SWIFTUI_VIEW_DEBUG` 按属性位选择记录内容。本机 `SwiftUICore.swiftinterface` 第 14615–14648 行给出位序。基线 `+load` 默认 63，[接入后的默认值](../../sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m)为 511，保留宿主已有值。63 开启类型、值、变换、位置、尺寸、环境，511 再请求 `phase`、`layoutComputer`、`displayList`。本轮 16.0 分别有 34、1、57 条记录带这三项，26.5 为 32、34、0。绘制项编号及布局对象由实验从这些字段提取。

同一 Debug 二进制在首屏静止后测量，16.0 按 63、511、511、63 冷启动，26.5 顺序相反。每次每项先预热 3 次，再计 15 次。下表为每版每档 30 次的中位数，单位 ms。两档都读到 8 个按钮和 11 个 SwiftUI 动作节点。

| 模拟器 | SwiftUI 记录数 | `getTree` 63 | `getTree` 511 | 单独读调试记录 63 | 单独读调试记录 511 |
|---|---:|---:|---:|---:|---:|
| iOS 16.0 | 293 | 6.56 | 5.82 | 0.355 | 0.288 |
| iOS 26.5 | 453 | 7.28 | 7.10 | 0.528 | 0.363 |

本轮未观察到 511 增加采集耗时。不同启动间有波动，26.5 的 511 组两次 `getTree` 中位数分别为 7.00、7.77 ms。单独读取另行计时，无需累加。本次未测跨帧匹配、RPC、无请求时的刷新成本和内存。样本、代码及复核脚本见 `swiftui-mask-cost.zip`。

## 会话引用接入后的 Android 实测

在 API 37 arm64 模拟器的 [ReferenceTapActivity](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/ReferenceTapActivity.kt) 上，同一 `@7` 从 `(540,338)` 移到 `(918,338)`，连续两次点击的应用记录为 `Calls move move`。移除 `@8` 并在原位置创建同名按钮后，旧引用返回 `NOT_HITTABLE` 和 `delivery=not_sent`，新按钮取得 `@19`。

立即采集曾在 `Remove` 回调前得到空差异，随后 `find` 已读到替代按钮。接入操作后帧等待后，在同一场景打开 `debug.mobileuse.perf`，依次执行 `find First --exact`、全局 `tree` 和 11 次同引用 `tap`。按进程过滤 `MobileUsePerf` 的 24 条成功 RPC，前两条为搜索和全局树，余下按操作前查询、操作后采集配对。11 次回执的差异均包含本次新增的 `First` 回调记录。去掉第一次点击后，余下 10 次的耗时如下。

| 计时范围 | 中位数（ms） | 最小到最大（ms） |
|---|---:|---:|
| 操作前 SDK 查询，RPC `total` | 4.30 | 1.94–28.68 |
| 操作后 SDK 采集，含帧等待，RPC `total` | 37.76 | 30.49–50.27 |
| 完整点击命令，CLI `meta.ms` | 238 | 197–287 |

SDK 计时从请求解码到写完响应。CLI 的计时已包含两次 SDK 请求、设备检查、发送和结果处理。该样例界面很小，数据用于分辨各阶段耗时。两次读树之间的事件由系统调度，后续动画和网络变化仍可能在回执之后出现。

## 会话引用唯一性验证

保留 [ADR 0017](../adr/0017-session-node-references.md#引用与身份) 的身份规则，不因异常注入新增运行时全树校验。同一 SDK 会话内，可确认的同一实例跨采集复用编号。单份完整快照中，节点和页面的 `id` 共用编号空间，每个编号只定义一次。`rootId`、遮挡者等可以多次引用同一编号。

**异常注入**　在 RPC 回包中人为给两个节点指定相同的 `localId`。全局 `tree` 或首次操作后的 `full` 写出后，后续正常采集在[比较旧基线](../../packages/mobileuse-daemon/src/snapshot/changes.ts)时持续返回 `ui.kind=unavailable`、`ui.code=AMBIGUOUS`，直至有效的全局 `tree` 替换基线。实验绕过了 SDK 的对象识别和编号分配。

**设备验证**　2026-12-20 在 `d280c1d` 上使用未修改的 Demo。Android API 37 覆盖 46 个目录场景，iOS 16.0 覆盖 21 个原生场景和 6 个 Flutter 场景（使用本地已有的 Flutter 构建）。另测 Android 适配器和计数器各一次，共 73 个场景、75 组操作。

每组从新应用会话的 `find` 开始，执行两次点击或双击，按需重新查找目标。75 组首次均返回 `full`，随后均返回以该记录为基线的 `diff`。逐份读取 `snapshotPath`，遍历完整树并用 [`assertSnapshotIntegrity`](../../packages/snapshot-test/src/index.ts) 交叉检查。229 份快照中的 21,405 条节点和页面定义均未发现重复编号。另查 571 份含早期版本的历史快照，也未发现重复定义。

**日常验收**　[设备用例](../../e2e/shared/cli.ts)从 `find`、结构化 `tree` 和操作后 `full`、`diff` 的 `snapshotPath` 读取完整树，统一检查编号和引用。[首次操作用例](../../e2e/android/input.e2e.ts)还会核对下一次 `diff` 的 `baseSnapshotId` 和同一节点的实际变化。

**复查条件**　运行时未对首次 `full` 单独查重、人工注入相同 `localId`、假设自定义适配器重复返回同一实例，均已纳入本次评估。没有新依据时，结束该项审查，无需重复注入或启动模拟器。

- 节点身份、编号分配或跨框架挂载的实现或契约有变化时，先说明哪项唯一性前提受到影响。能指出正常使用下可能重复输出同一编号的具体路径时，定向验证该路径。
- 正常采集出现重复定义时，保留原始快照和复现步骤，追查两处定义的来源。
