# UI 快照架构

Android 和 iOS SDK 在 App 进程内组装已构建的界面树。`mobileuse-daemon` 负责发布冻结快照、换算引用、保存 JSON 并生成展示结果。Agent 通过 [`mobileuse tree`](../../.agents/skills/mobileuse/references/tree.md) 查看和展开，通过 `find` 搜索。

## 1. 采集与查询

下图以 Android 混排页面为例。iOS 的窗口选择、并发回填和主线程合并见 [UIKit](#uikit)。各框架的采集细节见 [View](#view-与虚拟节点)、[Compose](#compose)、[SwiftUI](#swiftui) 和 [Flutter](flutter.md)。

```mermaid
sequenceDiagram
    participant CLI as mobileuse
    participant D as mobileuse-daemon
    participant W as UiModule 工作线程
    participant M as Android 主线程
    participant F as Flutter 根 isolate
    CLI->>D: tree.get（可带 rootId）
    D->>D: 锁、队列、目标与能力校验
    opt 指定 rootId
        D->>D: 核对会话，换算为目标 SDK 编号
    end
    D->>W: ui.getTree（包含隐藏节点，按需指定目标）
    W->>M: 枚举窗口，复用会话的原节点编号
    M->>M: 遍历原生与 Compose 节点
    opt 遇到 FlutterView
        M->>F: 向所属引擎请求 snapshot
        M->>M: defer 登记回填
    end
    M->>M: 记录页面层级，无待回填子树时解析页面根
    M-->>W: 初始树
    loop 仍有待回填子树
        F-->>M: MethodChannel 回包
        M-->>W: 异步解码，完成本批等待
        W->>M: 校验宿主并回填
        opt 最后一批回填完成
            M->>M: 解析页面根并分配页面编号
        end
        M-->>W: 更新最大本地编号
    end
    W->>W: 核对所需目标，编码响应
    W-->>D: screen、roots、pages、maxLocalId
    D->>D: 换算引用、写文件、发布新增绑定
    D-->>CLI: 按参数生成展示结果
```

同一份冻结快照的内容和编号保持不变。各框架可在不同帧采样，冻结发生在合并完成后。页面在采集期间发生变化时，Flutter 回填检查宿主连接状态和引擎身份，未比较路由版本或帧号。

## 2. 采集内核

[AndroidX Startup](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/MobileUseInitializer.kt) 在主进程启动 SDK，通过 `ServiceLoader` 发现扩展。iOS 通过 [MobileUseCore](../../sdk/ios/Sources/MobileUseCore/NodeSpi.swift) 注册扩展，内置 SwiftUI 采集器和 [Flutter 插件](flutter.md#5-ios-回填)共用同一套挂载机制。

| 扩展需求 | 负责对象 | 示例 |
|---|---|---|
| 接管框架子树 | `NodeProvider` | Compose 或 Flutter 识别宿主后遍历框架节点，遇到内嵌原生视图时交回原生采集器 |
| 补充控件信息 | `NodeAdapter` | 为已有控件补充[元数据和宿主扩展](../adr/0019-node-metadata.md)，保留通用采集结果和子树 |
| 跨帧合并 | `SnapshotContext` | 同一次采集共享取消状态、待回填任务与会话注册表。单条遍历路径另外携带裁剪、透明度和遮挡上下文 |

### 分发与回交

窗口根与普通子节点经 [ViewProvider.dispatch](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewProvider.kt) 分发。首个认领目标的 Provider 接管整棵子树。普通 View 由内置逻辑读取，适配器提供的非 View 对象走虚拟节点分支。框架内嵌原生视图时调用 `traversal.snapshotChild` 交回遍历。带自定义几何的 `MountedView` 直接按给定变换进入原生遍历。

自定义 Provider 通过 `idForVirtual` 登记节点时，`localKey` 需在同一宿主内唯一标识原目标。遍历序号或列表下标会随重排变化。能取得对象实例时，优先使用实例身份，例如 [Android 画布示例](../../demos/android/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoMobileUseExtensions.kt)。

```text
DecorView                                  ViewProvider
├── AndroidComposeView                     ComposeProvider 关联布局与未合并语义树
│   └── AndroidView 内嵌的 TextView          回交 ViewProvider
└── FlutterView                            FlutterProvider 保留宿主节点
    └── RootWidget … AndroidView           Dart 遍历 Element
        └── TextView                       按所属引擎和 platformViewId 回挂
```

### 异步子树与失败处理

1. 主线程读 UI。同步 Provider 直接返回子树。异步 Provider 先返回挂载节点，用 `ctx.defer` / `ctx.deferReply` 登记回填函数。各挂载点在遍历途中发出请求，可同时等待。
2. 请求协程通过 `drainPending()` 取出一批任务，在 `coroutineScope` 内并发等待，等待期间主线程可处理通道消息。回包在后台解码并生成待执行的合并操作，注册表和 UI 访问仍留在主线程。
3. 本批结果全部就绪后回主线程按登记顺序合并。回挂原生视图时可能发现新的异步挂载点，继续分批处理。每轮读取 `maxIssuedId`，最终上报涵盖窗口、页面、遮挡引用与全部回填节点的 `maxLocalId`。
4. SDK 按请求的 `timeoutMs` 计时（省略时默认 **10 秒**），主线程任务和所有批次共享剩余预算，与 iOS 保持一致。`isActive()` 检查本次请求是否仍有效。取消是协作式的，已开始的同步工作或 Dart 遍历可能继续执行，迟到回包在解码前丢弃且不会发布。见 [ADR 0007](../adr/0007-android-coroutines-rpc-lifecycle.md)。

任一挂载点失败，整次请求失败。`mobileuse-daemon` 也拒绝 `truncated: true` 的 SDK 结果。取舍见 [ADR 0005](../adr/0005-sdk-subtree-assembly.md)。

## 3. 节点与页面

[SDK 协议](../../protocol/schema/ui.ts) 定义 `UiGetTreeParams`、`UiGetTreeResult`、`RawNode` 和 `PageNode`。[守护进程协议](../../protocol/schema/daemon.ts) 定义 CLI 的参数和输出。SDK 只接收采集参数，子树范围、深度、格式和压缩都由 `mobileuse-daemon` 处理。

- `screen` 记录尺寸、单位、缩放、旋转和可选窗口偏移。`roots` 按窗口从低到高排列。`bounds` 表示屏幕坐标系中的布局矩形，Android 使用物理像素。
- `RawNode` 包含编号、类名、语义字段、`state`、`actions`、可见性和子节点。`role` 可表示显式语义角色或 Flutter 推断的业务分组。交互标记描述控件能力，启用状态另见 `state.enabled`。
- `origin` 标识节点来源（`view`、`compose`、`a11y`、`flutter`、`uikit`、`swiftui` 或扩展 Provider）。`source` 记录提取方式，例如 `adapter:<Name>`。交互与遮挡信息直接保存在节点上，平台信息归入 `ios` 和 `flutter`。`ext` 通过 `HostExtensions` 保留[宿主自定义数据](../adr/0019-node-metadata.md)。压缩时按父子 `origin` 的变化识别框架边界。
- [PageCollector](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/PageCollector.kt) 在同步遍历后记录已登记 DecorView 的 Activity、可见 AndroidX Fragment 层级及其根 View。异步子树全部回填后，再从同一份注册表解析 `rootId` 并分配页面编号，以包含回挂时才登记的根 View。没有异步子树时在首轮遍历结束时完成解析。`pages` 独立于节点树，与节点共用编号。只有子页面可定位时父页面可缺少 `rootId`。Dialog、Popup 窗口不会自动变成页面，Flutter Route 当前也不写入 `pages`。

### 字段来源

| 字段 | Android View | Compose 未合并语义 | Flutter |
|---|---|---|---|
| `text` | `TextView.text`，含 EditText 当前内容，缺失时取无障碍文本 | `EditableText` 优先，其次 `Text` | `Text.data` 或 `textSpan` 纯文本 |
| `hint` | `TextView.hint` 或无障碍提示 | placeholder 通常是独立 Text | `TextField.decoration.hintText` |
| `label` | `contentDescription` 或无障碍补充 | `ContentDescription` | 本地语义注解显式提供的标签 |
| `value` | 状态描述、滑块或进度值 | `StateDescription` 优先，其次范围进度 | 非密码 TextField 显式控制器的值或滑块语义值 |
| `testId` | resource entry 名或适配器覆盖值 | `TestTag` | 本地创建 Widget 的 `ValueKey<String>` |

文字保留在提供它的节点上。View 与 Compose 省略和 `text` 相同的 `label`。子节点文字不会提升到按钮上。

### 页面和操作

默认 `pages` 省略隐藏根，折叠没有独立内容且只包含一个可定位子页的框架容器。业务控制器、独立导航操作、分栏和模态入口保留。完整 JSON 中 `isContainer` 标记框架容器，`isPresented` 标记直接呈现的模态页。省略页面入口不注销原引用，仍可按页查询当前子树。

`actions` 描述已识别的操作。紧凑文本与 YAML 直接列出动作和可用参数，JSON 在 `actionParams` 中按动作名组织参数。选择目标时还要检查启用、可见性与遮挡。

| 操作 | 参数及含义 |
|---|---|
| `click`、`doubleClick`、`longClick` | 单击、双击、长按。长按可附 `minimumDurationMs` |
| `drag`、`longPressDrag` | 拖动、长按后拖动。可附 `minimumDistance`（px），单轴拖动可附 `axis`，先长按时可附 `minimumDurationMs` |
| `swipe`、`pinch`、`rotate` | 滑动、双指缩放、旋转。已知单一滑动方向时附 `direction` |
| `scroll`、`setText`、`setProgress` | 滚动、输入、设置进度。可设置进度时不据此推断拖动或滚动 |
| `expand`、`collapse`、`dismiss` | 展开、收起、关闭。按框架实际声明输出 |

iOS 无障碍节点的 `ios.geometry=unavailable` 表示没有有效屏幕矩形，零矩形只用于表示空区域，不能据此选取触摸点。

## 4. Android 窗口、坐标与可见性

[WindowRoots](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/WindowRoots.kt) 通过 `WindowManagerGlobal.mViews` 获取 Activity、Dialog、BottomSheetDialog、PopupWindow 等根视图，筛选已挂载、可见、宽高为正的窗口。按 `LayoutParams.type` 稳定升序排列，同类型沿用列表顺序。反射失败或无可用根时回退到生命周期跟踪的 Activity 窗口，可能缺失弹窗。

`UiModule` 在 App 前台且有活动窗口时开始遍历，先记录各窗口矩形，逐个查找与其相交的上层可触摸窗口。上层窗口通过 `OverlayBlocker.resolveId` 按需取号。每次采集都通过 `screen.hasWindowFocus` 记录本次枚举到的窗口中是否至少有一个持有焦点。系统权限框不属于应用进程，未获得焦点的应用仍保留自己的树。初始裁剪区为屏幕与窗口的交集。最低层窗口相对屏幕有偏移时，`screen.windowOrigin` 记录该原点。

[ViewGeometry](../../sdk/android/mobileuse-core/src/main/kotlin/io/github/mimichunterz/mobileuse/core/ViewGeometry.kt) 从根视图的屏幕位置逐层计算。无变换时累加子视图 `left/top` 并减去父级滚动量。有缩放或旋转时组合矩阵，映射矩形得到轴对齐包围盒。父容器开启 `clipChildren` 时，后代裁剪区继续与容器边界取交集。

可见性按下列顺序判定，正常可见时省略 `visibility`。

| 状态 | 条件 |
|---|---|
| `hidden` | View 非 `VISIBLE`、累计透明度低于 0.01 或矩形为空。原生遍历保留该节点，跳过其后代 |
| `offscreen` | 布局矩形与有效裁剪区无交集。优先相对最近滚动区域判断方向，其次用有效裁剪区或屏幕 |
| `blocked` | 上层模态窗口遮挡，或可交互节点、原生文本及 Compose 文本叶节点的裁剪后中心落入局部遮挡者范围。`byId` 和 `byName` 标识遮挡者 |

上层窗口可触摸、可聚焦且未设置 `FLAG_NOT_TOUCH_MODAL` 时按模态处理。非模态可触摸窗口只提供区域遮挡。View 按触摸分发顺序从上到下采集：父容器启用自定义子视图绘制顺序时，先取 `getChildDrawingOrder` 的结果再按 Z 值稳定排序，否则按 Z 值和原顺序排序；反射读取失败时回退到后者，不影响发送点击。节点按原子节点顺序输出。View 与 Compose 共用局部遮挡判断。上层容器自身能拦截触摸时使用其裁剪后的矩形，否则向下层兄弟传递其后代的遮挡矩形。这样可以保留嵌套按钮的引用，同时避免将空白容器整个视为遮挡物。该推断不计算任意形状的剩余可点击区域。可点击、可长按、可上下文点击、有触摸监听器或由应用类重写 `dispatchTouchEvent`、`onTouchEvent` 的透明 View 仍可能拦截触摸，仅有焦点能力不会触发该判断。Compose 中只声明 `pointerInput` 的布局同样按拦截者处理。

Android 的静态推断标记 `inferred: true`。自定义 `onInterceptTouchEvent` 可能与实际命中不同。

## 5. 各框架采集

以下描述当前实现。跨框架的控件能力识别规则见 [ADR 0006](../adr/0006-control-capabilities.md)。

### View 与虚拟节点

- [ViewProvider](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewProvider.kt) 结合 View 行为、`Checkable` 和无障碍信息采集状态与动作。输入能力来自编辑语义、设置文本动作或编辑器接口。对持有可编辑缓冲区的 TextView 还检查编辑器状态和按键监听器，排除只读字段。禁用节点不提供动作。
- 四向滚动能力或无障碍滚动动作提供 `scroll`。仅声明为滚动容器时保留 `state.scrollable`。滑块的前进、后退动作可用于调值，不能单独据此标记滚动。遮挡判断另检查点击、长按和触摸监听器。
- `NodeAdapter` 按具体类型、父类、接口的顺序匹配。命中后，适配器负责描述性字段与额外子对象，宿主状态和动作仍由 SDK 采集。真实子 View 照常遍历，额外子对象取自适配器的 `children`，不会同时展开无障碍虚拟子树。普通 View 的 `simpleName` 对匿名类回退到父类短名。
- [A11ySupport](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/A11ySupport.kt) 默认直接读取 View。存在无障碍代理、虚拟节点提供方、重写的 `onInitializeAccessibilityNodeInfo` 或 `createAccessibilityNodeInfo` 时，额外构造宿主无障碍节点。`ProgressBar` 即使已有状态描述也读取该节点，以免漏掉设置进度的动作。
- [ViewSemantics](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewSemantics.kt) 通过 `ViewReading` 和 `AccessibilityReading` 同步读取属性，按传入的 API 等级决定提示文字、状态和动作。读取器只在本次调用中借用平台对象。原生适配器负责 API 可用性、反射和节点回收。JVM 测试可直接提供属性和动作编号。
- 方法重写情况按运行时类弱引用缓存，继承的重写同样有效。代理和提供方每次按实例检查。API 29 起直接查询代理。API 24–28 通过字段检查，字段不可访问时仍读取无障碍节点以保留代理语义。
- 未匹配适配器时，无障碍节点可补充文字、提示和标签。API 36 起读取无障碍节点的三态勾选值，部分勾选时省略 `checked`。`value` 依次取 View 的 `stateDescription`、无障碍节点的 `stateDescription`、`rangeInfo` 或 `progress/max`。
- 带 `AccessibilityNodeProvider` 的自绘控件通过显式栈按深度优先顺序展开 `a11y` 虚拟子树。同一宿主内按虚拟编号去重，循环引用停止展开。遍历不设固定层数，枚举子节点和出栈时检查取消与超时。已声明的子节点无法读取时整次采集失败。
- [自绘图表](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#A20)通过 Android 无障碍接口公开各柱的范围、边界和点击能力。若业务信息只存在于对象属性中，可像[徽章适配器](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#B06)一样将标题和标签映射到快照。适配器返回的普通虚拟对象沿用父节点边界，动作列表为空。
- 每个 `RpcSession` 保存弱身份映射。请求在独立注册表中补齐当前树，完成编码和有效性检查后发布。取消、失败或迟到响应不替换已发布的绑定。
- 原生控件和适配器子对象按实例身份登记。Compose 另核对宿主和布局对象，无障碍虚拟节点还受提供方虚拟编号的生命周期约束。虚拟句柄只保留本次查询所需的元数据。

### Compose

[ComposeProvider](../../sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeProvider.kt) 以 `compileOnly` 引入 Compose UI。外层 ComposeView 走原生遍历。实现 `RootForTest` 的 ViewGroup 由 Provider 接管，读取 `semanticsOwner.unmergedRootSemanticsNode`，保留按钮和文字各自的节点。角色明确时命名为 `Compose.<Role>`，否则为 `ComposeNode`。

- [ComposeSemantics](../../sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeSemantics.kt) 直接读取未合并的 `SemanticsConfiguration`。状态来自 `SemanticsProperties`。点击、长按、输入、滚动、调值、展开、收起和关闭取自可用的语义回调。推导动作时不执行回调。布局和语义节点的实际关联仍由 Provider 负责。
- [修饰符采集](../../sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ModifierActions.kt)按布局身份关联未合并语义，保留声明双击、拖动、`pointerInput` 或持有 AndroidView 的无语义布局。仅有指针处理器时只记录潜在触摸区域，不执行处理函数或推断具体手势。仅对具有手势声明字段的候选读取检查属性。同一布局以内层 combinedClickable 的双击回调为准。变换回调未说明实际消费的分量，不据此声明缩放和旋转。布局访问依赖 Compose 内部的 getZSortedChildren、getModifier 及修饰符字段，升级时需复验。
- 几何以宿主窗口根的屏幕原点为基准。`boundsInWindow` 提供裁剪后区域，未裁剪矩形用 `localToWindow` 映射四角。旋转后的四角按边界顺序写入 `hitPath`，避免把外接框角落视为控件内部。矩形裁剪与覆盖证据见 [Android 触摸区域](#android-触摸区域)。
- 可见区域继续与外层裁剪区相交。零尺寸节点标记隐藏。无障碍隐藏标志与视觉隐藏分开处理，单独的 `Modifier.alpha(0f)` 可能无法从语义树识别。滚动轴语义或滚动动作提供滚动范围。按布局绘制顺序组织子节点，逆序判断遮挡。与空编辑框共用布局父节点、紧邻其下且完全位于框内的无动作文本叶节点，视为占位提示，保留其他遮挡判断。跳过 `layoutInfo.isPlaced == false` 的子树，已放置但处于视口外的节点仍按裁剪范围标记。
- 内嵌原生 View 优先通过宿主的 `getLayoutNode` 关联本次采集的布局对象。同框的多个 AndroidView 可分别回挂。宿主布局的四个屏幕角点用于还原局部到屏幕的变换，原生子树沿用同一裁剪区和上层覆盖关系。原生触摸区域在处理下层 Compose 兄弟节点前发布。无法读取宿主布局时沿用矩形匹配，四边容差各 2 px，仅双方唯一时回挂，歧义或未匹配的 View 挂到 Compose 根。

### Android 触摸区域

View、Compose 和 UIKit 在完整 JSON 中通过 `touch` 按需记录裁剪后的矩形 `clip`、覆盖或独立子动作的编号 `blockerIds`。View 和 UIKit 窗口根通过 `window` 记录显示屏 `displayId` 和触摸能力 `touchable`。UIKit 窗口另有场景标识 `ios.sceneId` 和层级 `ios.windowLevel`。旋转变换使用屏幕坐标的 `hitPath`，`clipsChildren` 表示该路径同时裁剪子节点。编号与节点使用同一份快照的全局编号。单独展开目标时，相关控件可能在子树外。

Compose 中已放置的布局保留原始 `bounds`，部分露出时另记录裁剪区域。仅声明 `pointerInput` 的布局可作为遮挡者出现在完整树中，其编号可以在 `blocked` 或 `blockerIds` 中找到。触摸处理器本身不产生 `click` 声明。

`visibility.blocked` 保留原有提示语义。普通控件的覆盖只影响[落点选择](ui-input.md#实时定位)。仅有中心遮挡提示时，其他覆盖区域可能缺失。

### Flutter

Android 与 iOS 端的 `FlutterProvider` 均保留原生 `FlutterView`，向所属引擎请求已挂载的 Element 树。回填时为子树重新编号，换算遮挡引用和坐标，再按引擎查找内嵌的原生视图。详见 [Flutter 快照架构](flutter.md)。

### UIKit

iOS 模拟器的采集结果省略窗口焦点。[会话](../../sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift) 收到 `ui.getTree` 后，在主线程执行 [UIKit 采集](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift)。[SnapshotContext.captureRoots](../../sdk/ios/Sources/MobileUseCore/NodeSpi.swift) 管理初始遍历、分批回填与子树拼接。回填结束后统一收集页面、计算遮挡，再在后台编码并传输结果。

异步 Provider 通过 `defer` 登记操作与合并闭包。使用回调的 Provider 可通过 `deferReply` 在遍历时立即发出请求。每批操作在同一 `withThrowingTaskGroup` 中并发等待和解码。整批成功后，主线程按登记顺序合并，合并时新登记的操作进入下一批。任一操作抛错时，任务组取消同批剩余子任务，当前批次不执行合并。

省略 `timeoutMs` 时默认采集预算为 10 秒。请求取消或超时会向整批子任务传播取消，已开始的同步解码在下一个取消检查点退出。迟到结果不会再次发送。即使初始遍历中途失败，采集退出时也会清空待回填操作、子树和上下文附件。

[窗口筛选](../../sdk/ios/Sources/MobileUseUIKit/WindowSelection.swift)只考虑前台应用场景中的可见窗口。场景必须包含至少一个可见的非 `UITextEffectsWindow` 窗口。资格成立后保留同场景可见的编辑浮窗，用于遮挡计算。多个场景都满足条件时返回 `AMBIGUOUS` 并列出场景标识，应用不活跃或没有可见窗口时返回 `APP_NOT_FOREGROUND`。仅在没有活跃的应用场景时，旧式宿主可通过应用委托中未关联场景的可见窗口进入视图树。窗口按层级升序排列，标签页和导航控制器按选中页和栈顶关联页面，模态页面归到实际展示它的控制器。

视图、虚拟节点、SwiftUI 节点和控制器由 [NodeRegistry](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift) 统一分配本地编号并按对象身份去重。遍历过程中通过 `TraversalContext` 按优先级分发已注册的 `NodeProvider`，并支持按类继承链匹配 `NodeAdapter` 补充自定义 `UIView` 的元数据与虚拟子项。控制器只通过 `viewIfLoaded` 关联已登记的根视图。列表仅采集已构建的视图，刷新后同一单元格保留编号并更新当前内容。

[UIKit 读取接口](../../sdk/ios/Sources/MobileUseUIKit/UIKitRuntime.swift)提供原生控件属性、页面关系和平台命中结果。模拟器直接访问 UIKit，[主机适配器](../../sdk/ios/Tests/SnapshotReplay/UIKit.swift)按视图身份和精确屏幕坐标读取录制时的转换和命中对象。实际遮挡区域由两条路径共用的 [Occlusion](../../sdk/ios/Sources/MobileUseUIKit/Occlusion.swift) 划分和计算。

[UIKitControl](../../sdk/ios/Sources/MobileUseUIKit/UIKitControl.swift) 分开记录可见文字、无障碍标签、提示、值和标识。标签与文字相同时省略标签，安全输入框及其后代省略 `text`、`label` 和 `value`。控件事件、无障碍特征和标准手势提供操作。平移需排除滚动、返回和系统弹窗的内部识别器。可编辑且启用交互的输入控件提供 `setText`。滚动容器标记 `scrollable`，只有允许滚动且内容连同边距超过视口时才提供 `scroll`。

[无障碍容器](../../sdk/ios/Sources/MobileUseUIKit/AccessibilityElements.swift) 优先读取非空的 `accessibilityElements`，否则按索引读取。虚拟节点标记 `origin=a11y`，`source` 记录读取方式。容器转换和屏幕坐标均不可用时，保留节点及子树，以空矩形和 `ios.geometry=unavailable` 标记位置缺失。采集器按对象身份去重，跳过已由视图树负责的 `UIView`。

采集器按当前屏幕方向将视图边界转换为屏幕坐标，包含窗口偏移、滚动和变换。首个窗口的非零原点写入 `screen.windowOrigin`。原始单位为 pt，`mobileuse-daemon` 将完整 JSON 换算为 px。隐藏或完全透明的视图及其后代标记 `hidden`。屏幕、窗口和启用 `clipsToBounds` 的祖先共同限定裁剪区。非空矩形完全在裁剪区外时标记 `offscreen`，部分可见时保留原始边界。未裁剪的父视图即使在视口外，后代也可能可见，展示规则见 [可见性、计数与深度](tree-compression.md#可见性计数与深度)。

### SwiftUI

[SwiftUIProvider](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift) 作为内置 `NodeProvider` 接入 `UIKitSnapshot`，从已挂载的 `_UIHostingView` 读取调试记录，内部拆分为解析器（`SwiftUIParser` 产出只读 `ParsedSwiftUINode`）、外部挂载表（`SwiftUIMounts`）与冻结器（`SwiftUIFreezer`），按原有层级生成 `origin=swiftui` 的子树，与 UIKit 共用 `NodeRegistry` 编号和屏幕坐标。文字和无障碍标签保留在 `Text` 节点上，标识写入 `testId`。同名文字各自拥有独立引用。

[MobileUseRuntime](../../sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m) 通过 ObjC `+load` 在应用入口前启用 SwiftUI 调试记录，宿主已有设置优先。[采集器](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIAttributeGraph.swift)在主线程持有宿主的 `ViewGraph` 和根子图，按子元素迭代顺序读取 AttributeGraph。每条记录的元类型、主值、附加属性和弱属性均取自同一树元素。无独立调试记录的元素只提升其子节点，顺序不变。动态值在本次读取内复制。缺少必要接口、根子图或解析所需的属性时，整次采集失败，保留上次有效绑定。

[SwiftUIRuntimeReading](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIRuntime.swift) 约定元类型、环境和原生类型转换的读取方式。模拟器构建选择 `LiveSwiftUIRuntime`，主机回放构建选择 [RecordedSwiftUIRuntime](../../sdk/ios/Tests/SnapshotReplay/Runtime.swift)。两个实现各自保留原生元类型或样本内的类型身份。解析器使用本次观测的 iOS 版本。

[文字解析](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIText.swift)共用原生和回放的 `Text` 读取入口，包含无障碍修饰器中的可选标签、拼接文字和嵌套格式参数。读取器负责原生转换和资源访问，[格式化规则](../../sdk/ios/Sources/MobileUseUIKit/SwiftUITextFormat.swift)使用传入的语言环境。当前回放仅支持确认主包没有本地化资源的 Demo。遇到其他资源、Formatter 或富文本时需先补充平台输入。

[SwiftUIGraphReading](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIAttributeGraph.swift) 按顺序提供根、子项、主值和附加属性。实时和回放共用一套遍历逻辑。遍历器先检查调试掩码和属性名，按需加载值，读完后代再复核弱属性。强制加载未请求的属性可能触发 AttributeGraph 断言。[采样探针](../../sdk/ios/Tests/SnapshotReplay/Probe.swift) 包装实时读取器，在解包前记录同一次加载的原值，未加载的键保留缺口。回放访问缺口时报告样本版本和路径，见[iOS 快照回放](../development.md#ios-快照回放)。

[身份核对](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIIdentity.swift)使用实际输出记录的完整弱属性和精确元类型，保留泛型实参。动作归属到外层按钮时，按钮仍用自身记录的身份。[解析器](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIParser.swift)在每个宿主内记录已见的候选，遇到同键记录时给前后节点都标记冲突。仅当弱属性仍指向本次主属性且候选唯一时，才登记可复用编号。缺证据和同键冲突都保留完整节点，分别分配临时编号。引用的失效与恢复见[实时节点查询](live-node-queries.md#2-让手势读取当前几何)。

采集器根据同一记录中的手势和动作识别按钮，优先将 `click` 归给单子节点链上带标识的节点，其次选择带布局的节点，最后使用动作节点本身。`state.enabled` 取自动作所在的环境。禁用按钮仍有 `click`，继承禁用状态的内部节点也会保留在压缩 YAML 中。

[手势绑定](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIInteractions.swift)保留原始组合结构。互斥组合汇总分支动作，长按后拖动生成一个 `longPressDrag`。同时组合不拆为独立操作。未解析绑定保留引用，内部按键绑定不参与触摸判定。

[SwiftUIMounts](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIMounts.swift) 在每个宿主内分别识别平台视图、控制器和滚动容器。iOS 16.0 的平台叶节点与 26.5 的独立适配器各登记一次挂载点。滚动容器内的内容以对应的原生滚动视图为坐标空间。遍历 UIKit 时，已关联的子树只在 SwiftUI 挂载点下输出一次，嵌套宿主独立解析。

挂载点将同一坐标空间中各边相差不超过一个显示像素的候选数记入 `ios.mountCandidates`。`ios.mountSource` 给出关联依据。

| 值 | 关联依据 |
|---|---|
| `layout` | 挂载点与原生候选按布局双向唯一匹配 |
| `stackOrder` | 同一 ZStack 的每个分支都能通过修饰器存储对象唯一对应声明，完整候选集合相同且没有其他挂载点竞争。按 `zIndex`、声明顺序与同一原生父视图下的图层顺序配对 |
| `ambiguous` | 有候选但无法唯一配对，保留原生层级 |
| `unmatched` | 未找到布局匹配的候选，保留原生层级 |

SwiftUI 标识在仅关联一个输入框、开关或滚动容器且接收者没有标识时转移给原生控件。SwiftUI 按钮保留自己的标识和动作，内部的独立按钮分别记录动作。状态与输入、滚动能力仍取自 UIKit。主线程完成合并后，[响应编码器](../../sdk/ios/Sources/MobileUseTransport/TreeResponse.swift) 在后台按显式栈逐节点编码视图和页面，避免深层混排耗尽工作线程栈。

完整树用 `ios.geometry` 标明 SwiftUI 节点的 `bounds` 来源。

| 值 | 范围 |
|---|---|
| `layout` | 节点自身的位置和尺寸，优先使用 |
| `mount` | 已关联的原生视图在屏幕上的边界 |
| `drawing` | 单子节点链的布局范围内，绘制层尺寸与文字排版缓存相符，各候选矩形一致。尺寸与边界允许一个显示像素的对齐差 |
| `children` | 已换算到屏幕坐标的子节点边界并集，排除 `shared` 与 `none` |
| `shared` | 单子节点链共享的布局范围。带动作的节点可保留外层范围，单靠该范围不能推断独立点击区域。手势绑定处另有布局时，通过 [touch.clip](#swiftui-路径和手势) 提供实际候选范围 |
| `none` | 未参与布局且不在单子节点链上的节点，记为空矩形并标记 `hidden`，不参与遮挡注册 |

解析 SwiftUI 调试记录时，遇到带有 `transform`（如 `.glassEffect`、`.geometryGroup`、`.drawingGroup`、`.scaleEffect`、`.rotationEffect` 引入的局部坐标空间）的节点，采集器按当前宿主或滚动容器的基准节点组合 `ViewTransform` 链表与待应用平移，将子树局部布局换算回所属宿主或滚动内容坐标系。文字绘制层在宿主或已匹配的滚动视图内按该坐标系查找。SDK 通过对应视图一次换算到屏幕坐标，保留变换后的轴对齐外接矩形。滚动视图启用裁剪时，子节点按滚动视口与祖先裁剪区的交集判断可见性，部分可见节点保留完整边界。标记为隐藏复用的分支和布局为空的文字保留在完整树中，标记为 `hidden`。

枚举无障碍元素后，SwiftUI 可能在同一宿主新增一个零尺寸调试根。若另有具备环境和有效布局的根，且额外分支的后代没有独立布局，允许从首个自带环境的后代开始解析。只跳过缺少环境、无独立语义的单子节点包装链，每个 `ModifiedContent` 必须与对应修饰器配对。保留无障碍虚拟节点，不借用其他根的启用状态。核对用例与后续调研见 [#79](https://github.com/MimicHunterZ/MobileUse/issues/79)。

缺少调试记录、无法取得启用状态所需的环境、记录格式或字段类型无法解析，或整棵宿主树存在半边布局且从未同时出现位置与尺寸时，整次请求返回 `UNSUPPORTED`。整棵宿主树缺少任何真实布局（`layout` 或 `mount`）时，整次请求返回 `INTERNAL`。失败时不发布部分快照。

### iOS 遮挡判断

[遮挡采集器](../../sdk/ios/Sources/MobileUseUIKit/Occlusion.swift)按裁剪后的矩形计算覆盖范围。触摸命中、动作声明和启用状态分别记录，透明背景的原生视图也可能拦截触摸。结果为快照时的推断，字段见 [iOS 遮挡证据](#ios-遮挡证据)。

- UIKit 对照同一窗口各级祖先上方的兄弟分支和更高层级的可见窗口。先沿相交视图的边界切分目标，再将每块中心转换为各窗口局部坐标，按窗口层级从高到低执行 `hitTest`。应用覆写命中方法时，若分区中心与水平或垂直方向的边缘命中结果不同，沿该方向二分查找变化位置，再用窗口核对各分区中心。矩形遮挡仅扣除完整落在命中视图局部边界内的分区。非轴对齐视图保留命中分区及路径，由选点器求交。同级窗口的枚举次序仅用于展示，同一上层级有多个窗口命中时不选定遮挡者。自定义命中逻辑可能在同一矩形内部产生差异。
- SwiftUI 在同一宿主内读取 ZStack 声明元组，通过修饰器存储对象、唯一文字或唯一剩余分支一一关联。先按 `zIndex` 排序，同值按声明顺序排列，分支记录 `ios.zIndex` 与 `ios.stackIndex`。异步挂载点保留所属分支和绘制顺序，待子树回填后再确定参与遮挡判断的目标。关联不唯一时标记 `ios.paintOrder=ambiguous`，保留原树。参与推断的层级标记 `zIndex+tuple`。排除 `allowsHitTesting(false)` 分支。空输入框（`text` 为空或缺失）正下层仅有一条条件文字且完全位于框内时，标记 `ios.placeholder=true`，仅排除该输入框对提示文字的遮挡。
- 按钮优先采用手势绑定处的布局，缺少独立手势布局时回退到节点已解析布局；非按钮内部的独立 SwiftUI 手势节点（带 `gesture`）同样作为交互节点参与遮挡目标检测与上层遮挡扣除；独立文字采用自身布局或绘制范围。按钮外层宽度和文字宽度都可能与手势区域不同。依次减去各遮挡者实际贡献的矩形，保留孔洞和窄边。多个矩形联合覆盖时，标准引用指向首个贡献者。
- [SwiftUI 命中路径](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIInteractions.swift)取自非矩形 `contentShape`。采集时调用形状的 `path(in:)`，传入局部布局大小，按当前宿主或滚动内容坐标系将端点和控制点变换到屏幕。保留填充规则、所有子路径和独立的裁剪范围。沿单子节点链关联到所属按钮，独立内层按钮的路径留在内层。矩形扣除后，若目标或相交的遮挡者有路径，则保留候选矩形并标记 `coverage=path`。通过 `byId` 读取上层路径，按点核对。该证据描述声明的命中范围，绘制填充和实际触摸分发另行判断。
- [手势声明](#swiftui-路径和手势)保留绑定节点和父子关系。iOS 16.0 从不同的手势修饰器读取优先级，26.5 从修饰器的组合器读取。两版都按手势本身的属性读取掩码和参数，按声明顺序解析组合分支。采集器不调用手势回调。独立交互对照见 [iOS 验收](../research/ios-validation.md#路径和手势验收)。

### iOS 遮挡证据

仅在裁剪后的目标区域被完全覆盖时标记遮挡，局部覆盖保留原有可见状态。`click` 仅表示控件具备点击能力，实际响应取决于运行时命中与手势竞争。仅存在遮挡证据时提供 `occlusion`。

| 字段 | 含义 |
|---|---|
| `coverage` | `partial`（局部矩形覆盖）、`full`（完整覆盖）或 `path`（需进一步检查路径） |
| `tested` | 本次判断使用的裁剪后矩形，可能小于节点 `bounds` |
| `remaining` | 扣除矩形遮挡后剩余的几何候选矩形（完整覆盖时为空数组） |
| `blockers` | 遮挡者的 `byId`、`byName`、`inferred` 和 `source`（`windowHitTest` 或 `swiftuiStack`），引用可在同份完整树中解析 |
| `blockers[].cells` | UIKit 命中该遮挡者的候选分区，单位为全屏 px。旋转控件还需与其路径求交 |

候选区域只描述几何范围，真实触发需交互验证（见[双版本独立对照](../research/ios-validation.md#双版本快照报告)）。

### SwiftUI 路径和手势

SwiftUI 的 `bounds` 保留布局来源。按钮有手势绑定处的布局时，`touch.clip` 保存其与视口的交集。`geometry=shared` 时仅在取得该独立范围后才提供此字段。

完整 JSON 保留手势修饰器与路径几何，几何与距离单位均为 px。

- **`hitPath`**：`clip` 为裁剪矩形，`evenOdd=true` 使用奇偶填充，否则为非零环绕规则；`elements` 按顺序保存指令 `verb` 与绝对坐标数组 `coords`（`x, y` 成对：`M` 起点、`L` 直线、`Q`/`C` 控制点与终点、`Z` 闭合且空坐标；曲线保留小数）。路径声明本身不产生 `click`。
- **`coverage=path`**：先检查点是否在 `remaining` 与目标裁剪/填充区域内，再按 `blockers[].byId` 排除落入上层路径裁剪与填充区域内的点。
- **`gesture`**：`priority` 为 `high`、`default`、`simultaneous` 或 `unknown`，可读掩码时附 `mask`；`tree.kind` 为 `tap` 时含 `count`，`longPress` 含 `seconds` 与 `maximumDistance`，`drag` 含 `minimumDistance`。`pinch` 和 `rotate` 分别记录最小缩放变化与角度变化（弧度），`physicalButtonPress` 保留内部按键诊断。组合手势 `exclusive`、`sequence`、`simultaneous` 的 `children` 按声明顺序保留两分支，未识别手势记为 `unknown`。回调顺序与实际接收者由运行时决定。

## 6. 引用与快照生命周期

SDK 用会话内编号描述节点、页面根和遮挡关系。`mobileuse-daemon` 只发布本次实际采集到的节点和页面，展示压缩不影响绑定。手势定位使用临时[节点索引](../../packages/mobileuse-daemon/src/snapshot/snapshot-nodes.ts)，保留祖先和窗口证据。各类查询的文件写入、编号发布、断连与差异基线见[实时节点查询](live-node-queries.md#1-引用文件与基线)。

## 7. 设备验收

[端到端测试](../../e2e/README.md) 通过真实 CLI 验证结构、局部展开、搜索、跨刷新复用与断连失效、混排坐标与超时恢复。[共享断言](../../packages/snapshot-test/src/index.ts) 读取 `snapshotPath` 的完整 JSON，校验节点和页面编号唯一、页面根和遮挡者引用可解析。压缩 YAML 只核对结构中的引用，正文可包含 `@数字`。搜索和按引用展开各自使用本次采集的完整快照，折叠与限深不改写完整文件。离线报告可点击编号对照截图，查看同一快照的压缩 YAML 与完整 JSON。

- [Android View 与 Compose](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html) 覆盖混排、裁剪、重叠、窗口、适配器和虚拟节点。
- [Flutter](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html) 覆盖动作归属、透明遮挡、混排、双引擎重建和切页。复现命令见 [设备验收](../../e2e/README.md#flutter-双端设备与发布验收)。
- [iOS 模拟器](../research/ios-validation.md#双版本快照报告)覆盖应用会话、UIKit 控件与几何、SwiftUI 调试树、双向混排及搜索。[性能验收](../research/ios-performance.md)分别测量主线程采集、后台编码与完整响应帧大小。按引用展开和搜索均重新采集。

[Android](../../e2e/android-performance.mjs) 和 [iOS](../../e2e/ios/performance.py) 性能脚本从 `snapshotPath` 的文件名 `tree-<时间戳>-<UUID>.json` 提取 `ui.getTree` 请求编号，只关联该编号的采集、分项计时、编码和 RPC 日志。并发请求与重连后的采集各有独立编号。

### Android 快照计时

在目标 Debug 应用前台运行 `node e2e/android-performance.mjs --device <serial> --app <appId> --out results.json`。[采集脚本](../../e2e/android-performance.mjs) 取得设备锁后保存并开启 `debug.mobileuse.perf`，释放锁前恢复原值。`--keep-prop` 会保留开启状态。更新脚本后需同步构建并重启本机 `mobileuse-daemon`。默认采集 11 次，汇总首轮和后 10 轮的中位数，单位为毫秒。逐次报告以纳秒记录耗时，必填字段缺失或格式错误时终止采集。

| 字段 | 统计范围 |
|---|---|
| `mainWaitNs`、`captureTotalNs` | 首次主线程排队单独计时。若任务在执行前被取消，等待计到协程退出，采集和主线程执行耗时均为零。采集从主线程开始执行到最后一批回填完成并检查快照状态，包含批次之间的等待。 |
| `mainTotalNs`、`mainLongestNs` | 首次主线程采集和各批主线程合并分别计时，前者求和，后者取最长一段。 |
| `deferredFetchNs`、`deferredMainWaitNs` | 每批从启动并发任务到全部解码完成的时间，以及随后等待主线程执行合并的时间。失败或取消时，日志保留已等待的时间。 |
| `breakdown.flutterChannelNs` | 以本次快照的 Flutter 宿主本地编号为键，记录 Android 调用采集通道到收到回调的往返时间，包含 Dart 采集。请求在遍历期间发出，可与主线程遍历和其他引擎重叠。采集结束后到达的回调不再更新明细。宿主编号须为正整数且不超过 `maxLocalId`，有 Flutter 宿主时必须记录解码与合并耗时。 |
| `breakdown.flutterDecodeNs`、`breakdown.providers.flutter` | 各引擎后台解码耗时之和，以及 Flutter 在主线程挂载与合并的自身耗时。并行解码的合计值可能超过整批等待时间。 |
| `rpcTotalNs` | 从 SDK 开始解码已接收的请求帧到写完响应。SDK 在计时结束后输出日志并读取进程峰值 RSS。SDK 返回 `TIMEOUT` 时记录 `timeout`，收到调用方取消并终止请求时记录 `cancelled`。 |
| `nodes`、`breakdown.maxLocalId` | 前者按完整快照树计数，后者为注册表发出的最大本地编号，包含页面和遮挡引用。遍历或回填中断时保留会话已发出的最大编号。 |
