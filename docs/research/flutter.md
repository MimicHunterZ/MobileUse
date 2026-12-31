# Flutter 调研与原型记录

> 本文保留 Flutter 3.47.6 的实验环境、对照数据、方案取舍和早期接口。现行实现见 [Flutter 快照架构](../architecture/flutter.md)，接入与复现见 [SDK 说明](../../sdk/flutter/README.md)。

## 1. 调研结论

原型选择在 SDK 内拼接子树。Dart 直接遍历 Element，结合 RenderObject、语义和命中测试补足 [Inspector 摘要缺失的证据](#43-弹窗场景实测摘要树)。例如弹窗打开后，摘要仍列出底层的五个编辑按钮，却没有遮罩及其遮挡关系。

## 2. 背景：为什么纯 Flutter 也算混排

纯 Flutter App 在 Android 上仍是普通 Android 进程（`MainActivity : FlutterActivity`），可以照常集成或注入原生 SDK。但整个 Flutter UI 在原生 View 树里只是一个 `FlutterView`：

```text
DecorView
 └─ FlutterView (SurfaceView/TextureView)   ← ViewProvider 只看得到这一层
     └─ [Flutter 的 Widget / RenderObject / Semantics，在 Dart isolate 内]
```

所以它和 `View → AndroidComposeView` 是同一种结构，适合用 `NodeProvider` 接管。与 Compose 的区别在于：Compose 的数据就在主线程，可以同步读取；Flutter 的数据在 Dart 侧，只能发消息过去再等回复，因此需要异步采集。

## 3. 术语：两阶段采集 与 多源合并

两者回答的是同一个问题：**谁把 Flutter 子树拼进原生树**。

| | 两阶段采集（首选） | 多源合并（否决） |
|---|---|---|
| 拼接位置 | 手机上的 SDK | 电脑上的 `mobileuse-daemon` |
| 过程 | SDK 同步遍历原生树，在 `FlutterView` 处留空位 → 释放主线程 → 经 MethodChannel 向 Dart 要子树 → 回填空位 → 交出完整树 | SDK 交出带空位的原生树；`mobileuse-daemon` 另经 VM Service 向 Dart 要子树并填入 |
| 代价 | SDK 内部要有异步采集流程 | `mobileuse-daemon` 要感知挂载点上下文（裁剪、遮挡、坐标），`NodeHandle` 一分为二；仅 debug 可用，且依赖 VM Service 连接 |

## 4. 调研依据

### 4.1 Flutter 官方调试工具链能提供什么

逐项检查了 `ext.flutter.*` 服务扩展：

| 能力 | 现成接口 | 评估 |
|---|---|---|
| Widget 树 | `inspector.getRootWidgetTree`（结构化 JSON） | 有类型名、层级、`textPreview`、`valueId`；没有坐标、状态、动作、可见性 |
| 布局 | `inspector.getLayoutExplorerNode` | 每个节点调用一次，只给相对父节点的偏移 |
| 语义树 | `debugDumpSemanticsTreeInTraversalOrder` | 只输出文本 dump，没有结构化接口 |
| 执行任意 Dart | VM Service `evaluate` | 早期实验依赖 flutter tool 的编译服务，后续另验[无宿主源码求值](flutter-runtime-probe.md#双端实验结果) |
| 交互 | flutter_driver 扩展 | 需在 App 内调用 `enableFlutterDriverExtension()` |

结论：**通道（VM Service）能用，现成的数据不够**。官方工具链里没有“带全局坐标与动作的结构化语义树”。

### 4.2 Flutter MCP 的实现

`dart_mcp_server` 的 `widget_inspector.get_widget_tree` 从设备外连 DTD → VM Service，调用 `ext.flutter.inspector.getRootWidgetTree`（`isSummaryTree` 对应 `summaryOnly`，`withPreviews: true`，`fullDetails: false`）。框架侧实现（`widgets/widget_inspector.dart` 的 `_getRootWidgetTreeImpl`）是从 `WidgetsBinding.instance.rootElement` 序列化诊断树，并对 `RenderParagraph` 附加 `textPreview`。

它只看 Flutter 这一层，不拼原生，所以不需要两阶段采集；它定位为开发期工具，要求 debug/profile 构建以及开发会话。

### 4.3 弹窗场景实测（摘要树）

Demo：`Scaffold` 中有一个 5 项 `ListView`（每项 `Card > ListTile > Text + ElevatedButton`）、`AppBar`、`FloatingActionButton`，启动后弹出 `AlertDialog`。用与 MCP `summaryOnly` 相同的参数拉取摘要树，共 42 个节点，原始 JSON 6375 B。

与 `RawNode` 逐字段对照：

| `RawNode` 字段 | 摘要树 | 实测表现 |
|---|---|---|
| `className` / `simpleName` | 有（`widgetRuntimeType`） | `ElevatedButton`、`ListTile` 等清晰可读 |
| `text` | 部分（仅 `RenderParagraph`） | 输入框内容、`hint` 缺失 |
| `label` / `value` / `testId` | 无 | — |
| `bounds` | **无** | — |
| `state` | **无** | — |
| `actions` | **无** | 只能按类型名猜 |
| `visibility.blocked` | **无** | `AlertDialog` 与 `Home` 同级，`Home` 内 5 个“编辑”按钮看起来可点，实际被弹窗遮罩挡住 |
| `visibility.offscreen` | **无** | 只能看到已构建的 5 项，得不出 `+N below` |

对 `mobileuse-daemon` 的影响：[压缩规则](../architecture/tree-compression.md#业务与语义节点)中，节点保留依赖 `actions`，缺失时 `ElevatedButton`（无动作、自身无文字）会被当作纯布局折叠，只剩子节点 `Text "编辑"`，按钮语义丢失。实测中“合并同构兄弟节点（`×N`）”的有损压缩违背“每个节点都有 `@ref`”，不采用。

### 4.4 flutter_driver 的点击实现：证明几何与遮挡可得

`flutter_driver/lib/src/common/handler_factory.dart` 的 `_tap`：

```dart
final computedFinder = await waitForElement(
  finderFactory.createFinder(tapCommand.finder).hitTestable(),
);
await prober.tap(computedFinder);
```

- `hitTestable()`（`flutter_test/lib/src/finders.dart` 的 `_HitTestableWidgetFinder`）：对候选 `RenderBox` 取 `localToGlobal(中心点)`，调 `WidgetsBinding.instance.hitTestInView`，命中路径中包含自身才算可点。该结果只描述中心点，仍需验证部分遮挡。
- `tap()`（`flutter_test/lib/src/controller.dart`）：`getCenter()` 取 `RenderBox` 中心，在 Dart 内合成指针事件。

因此 `bounds`、`blocked` 用的是 Flutter 自己的成熟 API；`actions` 读语义节点（无障碍标准数据）即可得到。

### 4.5 Inspector 进程内接口

| API | 用途 |
|---|---|
| `WidgetInspectorService.instance.getRootWidgetSummaryTree(group)` | 与 MCP `summaryOnly` 相同的摘要树 |
| `WidgetInspectorService.instance.toObject(valueId, group)` | `inspector-N` → `Element`，需验证 [`@protected` 访问限制](https://api.flutter.dev/flutter/widgets/WidgetInspectorService/toObject.html) |
| `debugIsWidgetLocalCreation(widget)` / `debugIsLocalCreationLocation(object)` | 摘要树的“项目代码创建”过滤规则 |
| 对象组 `groupName` / `disposeGroup` | 一组对应一份冻结快照 |

## 5. 被否决或降级的方案

| 方案 | 结论 | 原因 |
|---|---|---|
| 直接以 Inspector 摘要树作为 Flutter 子树 | 否决 | 缺 `bounds` / `state` / `actions` / `visibility`，压缩规则失效，遮挡场景会误导 Agent（§4.3） |
| `mobileuse-daemon` 经 VM Service 拉树并做多源合并 | 否决 | 见 §3；仅 debug 可用，且要把挂载点上下文暴露给 `mobileuse-daemon` |
| VM Service `evaluate` 读取 Flutter 子树 | 调试备选（§6.3） | 依赖 flutter tool 编译服务、本地源码和表达式所在库的导入环境 |
| 只做 Dart 版 SDK 直连 `mobileuse-daemon` | 否决 | 传输、RPC、`NodeRegistry` 要再写一套；看不到原生部分（`PlatformView`、`pages` 中的 Activity）；混合 App 仍需回到原生入口 |
| 原生侧读 Flutter `AccessibilityBridge` | 降级为兜底 | 不需要 Dart 依赖且可同步读取，但默认在系统无障碍关闭时不暴露；语义已被框架合并（违反“不做文本上提”），无 Widget 类型名，被弹窗挡住的下层语义直接消失而非标记 `blocked` |
| VM Service 补充信息（类型名、源码位置） | 保留为可选增强 | 进程内已能拿到，暂不需要；若后续 release 包需要，再评估 |

## 6. 原型验证结果

### 6.1 两轮快照原型

**首轮实测**（本地分支 `codex/flutter-snapshot-probe`，`8ab18d4`）。Android API 37 arm64 模拟器、Flutter 3.47.6 debug。表单、列表、弹窗、底部面板、浮层、透明遮挡、混排各采 6 次。每页末次 JSON 通过协议校验，使用现有 `serializeTreeYaml` 压缩。

- 宿主遍历至回填首次 12–36 ms，后五次各页中位数 3–12 ms，含 MethodChannel 和 Dart 编码，未走 SDK RPC。暂留 2 s 预算。
- Inspector 摘要缺少 `ModalBarrier`，自定义 Header 与 Text 共用 RenderBox。直接遍历可识别 5 个编辑按钮及 FAB 的遮挡。混排页按工厂登记的 platformViewId 回挂 TextView，宿主纵向偏移 189 px。
- 未聚焦输入框的语义缺少 setText。禁用按钮压缩后只剩文字，透明拦截节点被隐藏后 YAML 仍引用其编号。

**第二轮实测**（同分支 `e95f4bd`、`de61ad7`）。10 页各采 6 次，按 [ADR 0003](../adr/0003-preserve-ui-node-structure.md) 验证完整树与压缩视图。

- 商品页保留 399 个 Element。两个 ProductCard 分组和嵌套动作独立展示，禁用按钮可见。局部展开与 find 命中同一 InkWell，换快照后旧引用失效。业务分组仍用创建位置和内容数量推断。
- 两个 FlutterView 各绑定独立引擎。按所属引擎的 `platformViewsControllerDelegator.getPlatformViewById` 查找，两端 ID 0 均回挂正确。3 个原生控件与 2 个缩放色块对照截图，边界各分量误差 ≤ 1 px。
- 采集后、回填前替换路由，宿主检测到路由版本变化，丢弃旧结果并重采一次。同路由内更新未覆盖。现行[挂载复核](../architecture/flutter.md#2-引擎生命周期与通道)不检查路由版本。跨帧一致性另见 [#1](https://github.com/MimicHunterZ/MobileUse/issues/1)。

[早期摘要树对照方案](https://github.com/MimicHunterZ/MobileUse/blob/9b169e9fbd482fc13da3ea0b7c10736de3ed85d1/docs/research/flutter.md#L130-L148)尝试用 `toObject(valueId, group)` 找到 Element，再关联绘制、语义和命中路径。多个包装节点可共用一个 RenderBox，按绘制对象去重时，动作来源与展示节点的对应关系仍需单独核对。弹窗与按钮的实际对照见[控件能力实验](#9-控件能力动作归属与触摸命中)。

### 6.2 Android 接入结果

`SnapshotContext.defer` 支持异步子树，沿用同步 `NodeProvider` 接口。可选模块 `mobileuse-flutter` 以 `compileOnly` 引入对应引擎的 Flutter embedding，Dart 包 `mobileuse_flutter` 在每个引擎注册采集通道。超时返回 `TIMEOUT`，宿主解绑或更换引擎时丢弃旧回复。首版不检查帧或路由版本。

### 6.3 免改宿主源码原型

本地分支 `codex/flutter-connect-probe`（`1c70bda`、`2798496`）。Flutter 3.47.6、Android arm64、单引擎静态示例，宿主自行初始化 Binding 和 Zone。

- 未集成 SDK 的 Debug App 在 `flutter run` 下可通过 VM Service 读取 Flutter 子树。工具退出后 Inspector 仍可读，`evaluate` 缺少编译服务。用匹配源码执行 `flutter attach` 后，同一进程恢复采集。此路径未合并原生树。
- 临时工程副本添加 Dart 插件和 Android Debug 依赖，`dartPluginClass` 注册后等待宿主初始化 Binding。原工程文件哈希不变，重建安装后 `mobileuse tree`、`find` 可用。忽略节点编号，两条路径的 262 个 Flutter 节点逐项一致。
- 按 [ADR 0004](../adr/0004-build-only-integration.md)，采用单插件接入，临时构建保留为可选方案。单插件验证见 §7。

### 6.4 已集成 Android SDK，免 Dart 包

同分支 `93bba1a`，示例 APK 已包含原生 SDK 与 FlutterProvider。通过匹配源码的 `flutter attach` 为每个主 isolate 注册采集回调，原生 SDK 沿用 MethodChannel 合并子树。此原型依赖示例的库导入环境。

- 单引擎混排和双引擎均通过 CLI 采集、搜索、局部展开和旧引用失效检查。两个引擎的 PlatformView ID 均为 0，回挂正确，截图边界误差 ≤ 1 px。
- 调试连接断开后，同进程仍可重新采集。冷启动后回调丢失，实测首次采集返回 `TIMEOUT`，重新注册后恢复。正式接入需区分通道未就绪与采集超时。
- 未集成 Android SDK 的已安装应用目前只验证了 §6.3 的 Flutter 子树读取。

## 7. 单插件接入验证

这轮 Android 实验由宿主编译插件源码。后续改为[双 AAR 接入](../adr/0027-flutter-android-aar.md)。

1. **单依赖接入**。本地插件在 Debug 源集编译 `sdk/android` 的 protocol、core、sdk、flutter 源码，复用清单与 ServiceLoader 声明。插件引入 AndroidX Startup 和 HiddenApiBypass，Flutter 工具提供匹配引擎的 embedding。宿主仅声明开发依赖，移除手动挂载的 AAR、JAR 和 Dart 初始化。
2. **启动与多引擎**。Flutter 3.47.6 在用户 `main()` 前调用 `dartPluginClass.registerWith()`。替换第二个引擎时，示例延迟 11 秒再在自定义 Zone 内创建 Binding，超过原型的 10 秒上限。CLI 在等待期间返回 `NOT_FOUND`，随后自动恢复，两个 ID 为 0 的 PlatformView 分别挂回对应引擎。
3. **Release 隔离**。同一工程通过产物检查。Release 依赖图、合并清单、DEX 和 R8 映射均无 SDK，Dart AOT 编译记录无采集器。Flutter 自动生成的异常提示仍含插件名 `mobileuse_flutter`。切换构建模式需让 Flutter 重新生成原生注册文件，见[接入说明](../../sdk/flutter/README.md#应用接入)。

原型分支 `codex/flutter-connect-probe` 曾核对同一冻结快照的 YAML、完整 JSON、`find`、局部展开和截图。

## 8. 早期接口与正式实现的差异

[原始接口草案](https://github.com/MimicHunterZ/MobileUse/blob/9b169e9fbd482fc13da3ea0b7c10736de3ed85d1/docs/research/flutter.md#L182-L223)单独设计了 `AsyncNodeProvider`。正式实现沿用 `NodeProvider`，见[异步子树与失败处理](../architecture/ui-snapshot.md#异步子树与失败处理)。

### 8.1 异步挂载点（WebView / Flutter）

草案为 Flutter 和 WebView 预留异步接口。遍历时冻结挂载点几何、裁剪和遮挡信息，登记 `PendingMount`，后台等候 `AsyncSubtree`。回填时才把子树里的节点键和遮挡引用换成本地编号，回挂原生视图后可能再次发现挂载点。

原型的等待预算为 2 秒，任一挂载点超时即放弃整次采集。**等待期间必须释放主线程。** MethodChannel 回复经主线程消息循环投递，阻塞等待会造成死锁。原生树和异步子树仍可能跨帧，切换路由的实验见[两轮快照原型](#61-两轮快照原型)。

### 8.2 FlutterProvider

早期草案要求在 `main()` 手动初始化，因语义树要到下一帧才生成，不能等收到快照请求再开启。后续采用[插件自动注册](#7-单插件接入验证)。草案还考虑将 Widget 创建位置写入 `ext.flutter.creationLocation`，并通过 `AsyncSubtree.pages` 将 Navigator Route 作为宿主页面的子页面上报。两项均未按草案接入，当前来源查询见[Flutter 源码定位](../architecture/runtime.md#flutter)。

## 9. 控件能力、动作归属与触摸命中

针对 [#4](https://github.com/MimicHunterZ/MobileUse/issues/4)，在 Flutter 3.47.6、Android API 37 arm64 Debug 示例上扩展表单、卡片、列表与透明遮罩。首帧后遍历 Element，记录创建位置、绘制对象、`debugSemantics`、父子语义编号及合并标志。对各控件布局中心调用 `hitTestInView`。下表的 S 编号来自单次实验，各场景独立编号。第一列是实验选择的 Element。会话引用见[实时节点查询](../architecture/live-node-queries.md)。

| 展示与引用目标 | 语义来源 | 中心点命中路径节选 |
|---|---|---|
| ProductCard 内的 ElevatedButton | 按钮下的 RenderSemanticsAnnotations S6 提供 tap，内部 InkWell 无需另记一次 | 文字的 RenderParagraph、内层 RenderPointerListener、RenderSemanticsAnnotations，路径包含按钮对应的绘制对象 |
| 详情区 GestureDetector 与独立收藏 TextButton | RenderSemanticsGestureHandler S7 与子节点 S8 各有 tap | 详情行中心落在空白处，只命中背景。收藏按钮中心命中 RenderParagraph 和 RenderPointerListener |
| MergeSemantics 包裹的文字与勾选框 | RenderMergeSemantics S11 提供合并的 tap，子勾选框无独立动作节点 | 行中心落在空白处，勾选框中心命中 RenderCustomPaint、RenderSemanticsGestureHandler |
| ExcludeSemantics 内的手势区域 | 手势未发布独立语义 | RenderParagraph、RenderPointerListener、RenderSemanticsGestureHandler 仍在路径上 |
| CupertinoSwitch 与 CupertinoTextField | 各自外层 RenderSemanticsAnnotations S5、S6 提供 tap 和 focus | 分别命中 RenderCustomPaint、RenderEditable |
| 长列表 ListView | 外层 S4 没有滚动动作。其子 S35 提供 scrollUp、scrollDown、scrollToOffset 和滚动范围，列表项另有独立语义 | 列表中心命中子项 RenderPointerListener，路径也包含列表的 RenderClipRect |
| 透明 Listener、透明禁用按钮 | 透明子树没有发布 tap | 分别命中 RenderPointerListener、按钮内 RenderParagraph 和 RenderPointerListener，未命中底层按钮 |
| 透明 AbsorbPointer | 无语义动作 | 路径从 RenderOpacity 开始。RenderAbsorbPointer 吸收触摸时直接返回命中结果，自身未加入路径 |

列表漏报的原因是 Flutter 在视口使用双层语义时把滚动配置交给额外的子语义节点。该节点没有独立的 Element。只读绘制对象直接对应的语义会漏掉它，递归收集所有后代动作又会误收列表项的点击。应按语义边界区分滚动宿主与子项，并覆盖水平和垂直方向。

[输入框实验 #3](https://github.com/MimicHunterZ/MobileUse/issues/3) 中，默认 TextField 在未聚焦时的语义为 tap，聚焦后增加 setText。RenderEditable 两次均可读到非只读状态，焦点由 false 变为 true。只读及禁用样本的 RenderEditable 均为只读。采集无需主动改变焦点。

这些对照支持分别记录语义来源、展示目标与命中路径。Widget 创建位置可辅助选择展示节点，语义父子关系用于区分独立操作。中心点落空不能单独判定遮挡，必须找到拦截路径上的其他节点。后续实现交互时仍需验证实际操作点和事件响应。

设备回归时，在触摸拦截场景依次点击四个底层按钮的中心。透明 AbsorbPointer、禁用按钮和 Listener 均阻止了底层回调。只有 IgnorePointer 下方的按钮触发。前三个遮挡引用在同一份完整 JSON 中均可解析，遮挡者的动作列表为空。弹窗和底部面板的遮罩能定位到 ModalBarrier，外层 MaterialApp 不再承接点击动作。

滚动边界场景中，横向列表和纵向网格到达末尾后都能反向滚动。起点和末尾的压缩视图均显示 `scroll`，空列表和短内容仅保留 `state.scrollable`。长列表的滚动动作只属于 ListView，列表项分别保留自己的点击动作。

### 9.1 采集耗时对照

Android API 37 arm64 模拟器，Debug 构建。原生场景每个版本连续执行 25 次 `mobileuse tree --full --format json`，前 5 次预热。下表为后 20 次的中位数，单位为毫秒。主线程从同步采集开始计至页面收集结束，SDK 从请求处理开始计至结果转为 JSON，CLI 包含进程启动和结果解析。

| 原生场景 | 主线程改前 → 改后 | SDK 改前 → 改后 | CLI 改前 → 改后 |
|---|---|---|---|
| A01 表单 | 0.611 → 1.260 | 2.406 → 2.123 | 77.200 → 73.339 |
| A20 自绘图表 | 0.645 → 1.368 | 2.394 → 4.744 | 74.255 → 83.753 |
| A22 纵向列表 | 1.266 → 1.300 | 2.995 → 1.920 | 91.503 → 70.520 |

逐个读取 View 的无障碍信息后，表单与图表主线程中位数分别增加 0.649 和 0.723 毫秒，主线程 P95 分别从 0.907、1.359 增至 6.012、8.446 毫秒。三场景 SDK 最大耗时从 36.603 变为 35.182 毫秒。这轮对照在补充 API 36 三态勾选读取前完成。

Flutter 3.47.6 的商品卡片和长列表在首次采集后各执行 10 次压缩 `mobileuse tree`。Dart UI isolate 计时包含 Element 遍历、命中测试和 JSON 编码，CLI 计时包含拉起进程及压缩输出。单位为毫秒。

| Flutter 场景 | Dart 中位数改前 → 改后 | CLI 中位数改前 → 改后 |
|---|---|---|
| 商品卡片 | 12.77 → 3.67 | 143.5 → 86.5 |
| 长列表 | 31.05 → 8.46 | 226.0 → 112.5 |

以上采集中均未超时。模拟器负载和 Debug 预热差异较大，尤其是改造前的长列表前几次采集。数据用于检查示例在当时 2 秒预算下的表现，真实业务页面的耗时仍需单独测量。

### 9.2 Android View 按需读取无障碍信息

本轮比较 `88b5dbb` 与按需读取版本。使用同一台 API 37 arm64 模拟器和 Debug 应用，每个场景每版连续执行 25 次 `mobileuse tree --full --format json`，前 5 次预热。计时从同步任务确认前台状态后开始，至页面收集结束。调用次数只统计 SDK 对宿主 View 的 `createAccessibilityNodeInfo()` 调用，虚拟子节点仍逐个读取。

| 场景 | 每份快照调用次数 | 主线程中位数（毫秒） | 主线程 P95（毫秒） |
|---|---|---|---|
| A01 表单 | 15 → 0 | 0.798 → 0.569 | 2.273 → 0.808 |
| A22 纵向列表 | 43 → 0 | 1.382 → 1.064 | 4.199 → 3.306 |
| A20 自绘图表 | 12 → 1 | 0.805 → 0.773 | 2.371 → 2.285 |
| B09 自定义输入与勾选 | 17 → 2 | 0.858 → 0.657 | 2.902 → 0.951 |

A20 保留图表宿主的虚拟子树，B09 保留自定义输入和部分勾选的语义。另对照 A17、B05、B08、B10、B11，九个场景各取最后一份完整树，按遍历顺序比较节点数量、类型、状态、动作、文本、值、提示和标签，结果一致。耗时受模拟器负载影响，按需读取的直接收益是减少节点构造次数。
