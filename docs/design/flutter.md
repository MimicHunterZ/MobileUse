# Flutter 接入设计记录

> 状态：调研结论 + 待原型验证。规格以 [commands/tree.md §4.7 第 5、6 点](../commands/tree.md) 为准；本文记录调研依据、被否决的方案与实施计划，供 Flutter 落地时参考。源码依据基于 Flutter 3.47.6。
>
> 范围：只覆盖 UI 快照（`ui.getTree`）。点击等交互暂不讨论。

## 1. 结论

| # | 结论 |
|---|---|
| F1 | 自研 `FlutterProvider`，拆成两半：Kotlin 半边在 SDK 内，认领 `FlutterView`；Dart 半边是 App 内的 pub 包 `mobileuse_flutter`，负责遍历 Flutter 的树。两半经 MethodChannel 通信。 |
| F2 | Flutter 子树在 **SDK 内**通过两阶段采集拼进原生树，不在 `mused` 做多源合并。`mused`、协议、压缩、YAML 均不改。 |
| F3 | 数据源与 Flutter 官方调试工具相同（Element 树 + RenderObject + 语义），但在进程内直接调用，不经 VM Service：结构取 Inspector 摘要树，几何与遮挡照搬 flutter_driver，语义字段与动作读语义节点。 |
| F4 | Flutter 引擎的无障碍桥（`AccessibilityBridge`）只作兜底，不作主数据源。 |
| F5 | 当前只支持 debug 构建（摘要树依赖 `--track-widget-creation`）。App 需加一个 pub 依赖并在 `main()` 中初始化一行。 |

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

| | 两阶段采集（采用） | 多源合并（否决） |
|---|---|---|
| 拼接位置 | 手机上的 SDK | 电脑上的 `mused` |
| 过程 | SDK 同步遍历原生树，在 `FlutterView` 处留空位 → 释放主线程 → 经 MethodChannel 向 Dart 要子树 → 回填空位 → 交出完整树 | SDK 交出带空位的原生树；`mused` 另经 VM Service 向 Dart 要子树并填入 |
| 代价 | SDK 内部要有异步采集流程 | `mused` 要感知挂载点上下文（裁剪、遮挡、坐标），`NodeHandle` 一分为二；仅 debug 可用，且依赖 VM Service 连接 |

## 4. 调研依据

### 4.1 Flutter 官方调试工具链能提供什么

逐项检查了 `ext.flutter.*` 服务扩展：

| 能力 | 现成接口 | 评估 |
|---|---|---|
| Widget 树 | `inspector.getRootWidgetTree`（结构化 JSON） | 有类型名、层级、`textPreview`、`valueId`；没有坐标、状态、动作、可见性 |
| 布局 | `inspector.getLayoutExplorerNode` | 每个节点调用一次，只给相对父节点的偏移 |
| 语义树 | `debugDumpSemanticsTreeInTraversalOrder` | 只输出文本 dump，没有结构化接口 |
| 执行任意 Dart | VM Service `evaluate` | 依赖 flutter tool 的表达式编译服务（需 `flutter run` / `attach` 会话与本地源码） |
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

对 `mused` 的影响：§5.2 压缩依赖 `actions`，缺失时 `ElevatedButton`（无动作、自身无文字）会被当作纯布局折叠，只剩子节点 `Text "编辑"`，按钮语义丢失。实测中“合并同构兄弟节点（`×N`）”的有损压缩违背“每个节点都有 `@ref`”，不采用。

### 4.4 flutter_driver 的点击实现：证明几何与遮挡可得

`flutter_driver/lib/src/common/handler_factory.dart` 的 `_tap`：

```dart
final computedFinder = await waitForElement(
  finderFactory.createFinder(tapCommand.finder).hitTestable(),
);
await prober.tap(computedFinder);
```

- `hitTestable()`（`flutter_test/lib/src/finders.dart` 的 `_HitTestableWidgetFinder`）：对候选 `RenderBox` 取 `localToGlobal(中心点)`，调 `WidgetsBinding.instance.hitTestInView`，命中路径中包含自身才算可点。这就是 `blocked` 的精确判定。
- `tap()`（`flutter_test/lib/src/controller.dart`）：`getCenter()` 取 `RenderBox` 中心，在 Dart 内合成指针事件。

因此 `bounds`、`blocked` 用的是 Flutter 自己的成熟 API；`actions` 读语义节点（无障碍标准数据）即可得到。

### 4.5 可在进程内复用的 Inspector 公开 API

| API | 用途 |
|---|---|
| `WidgetInspectorService.instance.getRootWidgetSummaryTree(group)` | 与 MCP `summaryOnly` 相同的摘要树 |
| `WidgetInspectorService.instance.toObject(valueId, group)` | `inspector-N` → `Element` |
| `debugIsWidgetLocalCreation(widget)` / `debugIsLocalCreationLocation(object)` | 摘要树的“项目代码创建”过滤规则 |
| 对象组 `groupName` / `disposeGroup` | 一组对应一份冻结快照 |

## 5. 被否决或降级的方案

| 方案 | 结论 | 原因 |
|---|---|---|
| 直接以 Inspector 摘要树作为 Flutter 子树 | 否决 | 缺 `bounds` / `state` / `actions` / `visibility`，压缩规则失效，遮挡场景会误导 Agent（§4.3） |
| `mused` 经 VM Service 拉树并做多源合并 | 否决 | 见 §3；仅 debug 可用，且要把挂载点上下文暴露给 `mused` |
| VM Service `evaluate` 动态注入序列化代码（零集成） | 否决 | 依赖 flutter tool 编译服务与本地源码，大段表达式难维护 |
| 只做 Dart 版 SDK 直连 `mused` | 否决 | 传输、RPC、`NodeRegistry` 要再写一套；看不到原生部分（`PlatformView`、`pages` 中的 Activity）；混合 App 仍需回到原生入口 |
| 原生侧读 Flutter `AccessibilityBridge` | 降级为兜底 | 不需要 Dart 依赖且可同步读取，但默认在系统无障碍关闭时不暴露；语义已被框架合并（违反“不做文本上提”），无 Widget 类型名，被弹窗挡住的下层语义直接消失而非标记 `blocked` |
| VM Service 补充信息（类型名、源码位置） | 保留为可选增强 | 进程内已能拿到，暂不需要；若后续 release 包需要，再评估 |

## 6. 实施计划

### 6.1 原型（scratch 中先行，验证后再入库）

沿用 §4.3 的弹窗 demo，Dart 半边按以下步骤产出 `AsyncSubtree` JSON：

1. 调 `getRootWidgetSummaryTree(group)` 得到结构、类型名、文字。
2. 对每个 `valueId` 调 `toObject` 拿到 `Element`，向下找到首个 `RenderBox`。
3. 补字段：`bounds`（`getTransformTo(null)` 映射 `paintBounds`）；`blocked`（中心点 `hitTestInView`）；`actions` / `state` / `label`（语义节点）。
4. 输出 JSON，喂给 `mused` 现有压缩逻辑，检查 YAML。

验收：
- 5 个“编辑”按钮与 FAB 标记为 `blocked by @<弹窗遮罩或弹窗节点>`，`inferred: false`。
- `ElevatedButton` 带 `click`，压缩后不被折叠。
- `AlertDialog` 中的 `TextButton` / `FilledButton` 带 `click` 且未被遮挡。
- `bounds` 与 flutter_driver `getCenter` 结果一致。

原型要解决的拼接细节（数据都拿得到，问题在“怎么对上”）：
- 摘要树中的 `StatelessWidget` 等包装层没有自己的 `RenderObject`，需向下找首个绘制节点；多个摘要节点共享同一 `RenderBox` 时如何去重。
- 一个按钮由多层 Widget 组成，语义动作要挂到摘要树中显示的那个节点上。
- 命中测试接住点击的对象如何映射回最近的已编号节点（作为 `byId`）。

### 6.2 入库（原型通过后）

- [ ] SDK：异步采集流程（`AsyncNodeProvider`、`MountContext`、`AsyncSubtree`、回填、`pages` 贡献），按 tree.md §4.7 第 5 点。
- [ ] SDK：`mobileuse-flutter` 模块（Kotlin 半边）：认领 `FlutterView`、坐标换算、`PlatformView` 回交。
- [ ] `sdk/flutter/`：pub 包 `mobileuse_flutter`（Dart 半边）。
- [ ] demo 与 `e2e/`：纯 Flutter 页面 + 内嵌 `PlatformView` 场景。

## 7. 待确认问题

1. Kotlin 半边如何依赖 Flutter embedding：`compileOnly` Flutter 官方 Maven 仓库中的 embedding 产物，还是全用反射？
2. Android SDK 经 JVMTI 动态注入时，Kotlin 半边与 pub 包的 Android 侧代码在类加载上如何协作（注入的 dex 与 App 自带的 Flutter 插件不在同一个 ClassLoader）。
3. 异步挂载点超时，目前规定为整份快照报 `TIMEOUT`；是否改为允许把该挂载点标记为“未采集”并返回其余部分（需改协议）。
4. 多 `FlutterEngine` / 多 `FlutterView`（add-to-app、FlutterFragment）场景下 Inspector 对象组如何区分。
5. release 包是否需要支持：需要的话，退路是不用摘要树，直接遍历 Element 树或读语义树。
