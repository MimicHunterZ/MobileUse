# Flutter UI 快照与运行时架构

Flutter 页面从原生窗口开始采集。`FlutterProvider` 找到挂载的引擎，Dart 遍历已挂载的 Element，原生 SDK 回填子树并返回一次 `ui.getTree` 响应。执行 Dart 片段时，原生插件复核引擎和实例，开发机通过 [Dart VM Service](#6-dart-代码执行eval) 求值。

## 1. 构建与注册

[开发依赖](../../sdk/flutter/README.md)同时提供原生与 Dart 插件。原生插件按引擎创建实例，Dart 在每个根 isolate 注册一次。应用仍自行创建 Binding、选择 Zone 并调用 `runApp`。

- **Android** 的 [Git 插件](../../sdk/flutter/mobileuse_flutter/android/build.gradle.kts)仅在 Debug 引入两个同版 Maven AAR。AndroidX Startup 在 `mobileuse-sdk` 中初始化原生服务，`mobileuse-flutter` 通过 ServiceLoader 提供 `NodeProvider` 和 `FlutterEvalService`。桥接以 Flutter 3.35.0 的 embedding 编译，实际引擎由宿主提供。
- **iOS** 的 [SwiftPM 插件](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Package.swift)通过软链接解析仓库根包。[CocoaPods](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter.podspec) 在安装阶段将 SDK 源文件以软链接引入同一 Pod target，使用 `MOBILEUSE_SINGLE_MODULE` 区分导入方式。两种构建共用桥接实现。Flutter 3.47.6 在 iOS 上仍会注册开发依赖，插件仅在 Debug 模拟器启用采集和求值。
- 切换构建模式时需重新生成注册文件。iOS 离线构建还需注意 [Widget 创建位置配置](../../sdk/flutter/README.md#应用接入)，它会影响业务分组和外层控件的动作归属。

两个坐标都读取插件所在提交的 [VERSION](../../VERSION)。Gradle 解析 App 的运行时依赖后，插件只检查包含本入口的依赖图。选中的 MobileUse 模块与标签不一致时，构建报告期望版本和冲突坐标。这个检查不改动宿主 KGP 或 stdlib。选型见 [ADR 0027](../adr/0027-flutter-android-aar.md)，接入方式见 [Flutter SDK](../../sdk/flutter/README.md#androidapi-24)。

## 2. 引擎生命周期与通道

Dart 采集器通过[生成的通道类型](../../sdk/flutter/mobileuse_flutter/lib/src/generated_protocol.dart)组织快照，原生端将引擎局部编号和坐标转换到宿主空间。双方使用同一个引擎的 `io.github.mimichunterz.mobileuse/tree` 通道。

```mermaid
sequenceDiagram
    participant K as MobileUsePlugin
    participant D as MobileUseFlutter
    participant H as 宿主应用
    participant P as FlutterProvider
    K->>K: onAttachedToEngine，监听 ready
    D->>D: registerWith，跳过非 Debug、后台 isolate 和重复注册
    H->>H: 在应用选择的 Zone 中初始化 Binding
    D->>D: 开启语义，等待帧结束与首帧栅格化
    D->>D: 安装 snapshot 处理器
    D->>K: ready
    P->>K: 检查所属引擎的就绪状态
    P->>D: snapshot
    D-->>P: 当前引擎的节点与创建位置表
```

Flutter 工具从 `src/main` 发现 [Android 插件入口](../../sdk/flutter/mobileuse_flutter/android/src/main/java/io/github/mimichunterz/mobileuse/flutter/MobileUsePlugin.java)。Debug 变体委托给 [MobileUseBridge](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/MobileUseBridge.kt)。每个入口持有独立委托，查找引擎时核对其插件注册表中的实例是否就是该委托的入口。解绑时从活跃列表移除，清空处理器、通道和 `ready`。Release 和 Profile 若编译入口则使用[空实现](../../sdk/flutter/mobileuse_flutter/android/src/noop/java/io/github/mimichunterz/mobileuse/flutter/MobileUseFlutter.java)。

Flutter 3.47.6 的 Dart 注册器在用户 `main()` 前执行。[Dart 采集器](../../sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart) 等待 `BindingBase.debugBindingType()` 非空，检查间隔从 16 ms 逐次翻倍至 1024 ms，之后保持该间隔。慢启动不会因固定的等待上限漏注册。

| 场景 | 行为 |
|---|---|
| 冷启动、新增或重建引擎 | 已挂载原生插件但尚未收到 `ready` 时，[FlutterChannel](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/FlutterChannel.kt) 立即返回 `NOT_FOUND`，消息为 `Flutter snapshot channel not ready` |
| 普通切页、Widget 重建 | 沿用原引擎的通道，刷新 `tree` 取得新内容 |
| 多个可见引擎 | 各自判断就绪状态。任一挂载点失败，本次快照整体失败 |
| 已就绪但采集超时 | 返回 `TIMEOUT`，丢弃迟到结果 |
| 仅 Dart 热重启 | 原生插件可能继续保留旧的 `ready` 值，此路径尚未完成设备验证 |

两端在请求发出和回填时核对宿主、引擎与引擎报告的 UI isolate ID。采集期间，宿主视图从窗口移除或从引擎解绑会使挂载失效。即使重新挂回原对象，本次采集也以 `TIMEOUT` 结束，避免将旧回包与新挂载混用。Android 按 FlutterView 监听窗口和引擎解绑。iOS 仅在模拟器 Debug 构建中，由插件的 Objective-C 桥跟踪 Flutter 宿主类的 `willMoveToWindow:` 与引擎的 `setViewController:`。窗口变动或重设控制器时，桥清除挂载标记，通知仍在等待该标记的采集请求立即结束。销毁引擎可能丢弃未回复的消息。其他挂载和已发布的冻结记录保持不变。

### 编辑客户端

- **Android**：Flutter 输入框失焦后，`FlutterView` 可能仍有焦点并保留旧编辑连接。API 24 上，搜索提交后 Dart 已经释放客户端，此时旧连接仍会接受文本，输入框却没有变化。仅检查 Android 窗口、宿主 View 和连接身份会漏掉此状态。[FlutterProvider](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/FlutterProvider.kt) 通过 `InputConnectionGuard` 参与[编辑前复核](ui-input.md#编辑操作)。对于 `FlutterView` 上的 `InputConnectionAdaptor`，[客户端检查](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/FlutterEditor.kt)要求当前目标为 `FRAMEWORK_CLIENT`、客户端 ID 匹配且双方持有同一个编辑对象。失效返回 `NOT_FOUND`，无法读取 embedding 内部字段返回 `UNSUPPORTED`。嵌入的原生输入框继续走 Android 检查。纯原生应用无需引入 Flutter。
- **iOS 模拟器**：无需 Flutter 桥接拦截或私有字段访问。`FlutterTextInputView` 遵守公开协议 `UITextInput` 与 `UITextInputTraits`，其 `canBecomeFirstResponder` 直接反映底层 `_textInputClient != 0`，iOS SDK 在 `@MainActor` 检查 `canBecomeFirstResponder == true` 即可在 Dart `clearClient` 到 `hide` 的短窗口内拒绝已失效客户端并返回 `NOT_FOUND`。`type` 直接调用 `insertText` 走 Dart `TextInputFormatter` 与 `onChanged`（不先调用 `shouldChangeText`，避免 `\n` 误触发提交）；`fill` 单次调用 `replace(all, withText:)`，在 `enableInteractiveSelection: false` 上仍生效且拒绝清空时不残留选区；`key action` 在非 `.default` 的 `returnKeyType` 下调用 `shouldChangeText(in:replacementText: "\n")` 派发单次提交（`TextInputAction.newline` 映射为 `.default`，返回 `UNSUPPORTED`）。`MobileUse` / `MobileUseUIKit` 保持零 Flutter 依赖。

## 3. Dart 子树

`snapshot` 从 `WidgetsBinding.instance.rootElement` 开始递归 `visitChildren`。每个 Element 独立编号，多个包装节点可共享同一个绘制对象。隐藏节点和已构建的视口外缓存项仍在完整树中，未构建的列表项没有节点。当前按 `platformDispatcher.views.single` 读取单个引擎的视图。

| 数据 | 采集方式 |
|---|---|
| 结构与身份 | `widget.runtimeType` 生成 `simpleName` 和 `flutter.<类型>`。[位置采集器](../../sdk/flutter/mobileuse_flutter/lib/src/widget_sources.dart)结合 `debugIsWidgetLocalCreation` 和创建文件判定 `flutter.local`，本地 Widget 的 `ValueKey<String>` 对应 `testId` |
| 几何 | `findRenderObject()` 取得已布局的 RenderBox，用 `getTransformTo(null)` 映射布局矩形。Android 不传参数时乘 `devicePixelRatio` 后传递保留小数的局部 px，宿主变换完成后才分别向上取整四边，保留左闭右开区间内的整数像素；iOS 传入 `unit: "pt"` 直接输出局部逻辑点（`pt`）。未布局时标记 `flutter.noBox` |
| 可见性 | `Offstage` 和透明度为零的 `Opacity` 向后代传播隐藏状态。视口和 `ClipRect` 参与裁剪，完全移出裁剪区时记录方向 |
| 文字与状态 | 文字来自 Text。Flutter 内置和独立 Material 包各自定义 TextField，均读取输入提示和显式控制器内容，`obscureText` 为真时省略值。状态优先取自语义标志，输入框结合 RenderEditable 的只读和焦点状态。字段对应关系见 [统一节点模型](ui-snapshot.md#3-节点与页面) |
| 语义与动作 | 读取 `RenderObject.debugSemantics` 中的点击、长按、输入和四向滚动及偏移滚动动作。勾选与开关状态共用 `checked`，混合状态省略该字段。禁用控件保留状态并清空动作 |
| 原生挂载点 | `RenderAndroidView.controller.viewId` 与 `RenderUiKitView.viewController.id` 写入 `flutter.platformViewId`。Dart 通过通道内的 `flutter.clipRect` 传递各级视口和 `ClipRect`（含自定义矩形）相交后的裁剪区域（单位同 `bounds`），同时对可见的平台视图节点执行 `hitTestInView` 以识别 Flutter 弹层遮挡 |

**动作归属。** [Dart 采集器](../../sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart)按语义节点身份去重，已并入父级的语义由合并边界提供。优先关联最近的本地 Widget。应用创建的控件保留本地标记，`material_ui` 和 `cupertino_ui` 包内部创建的实现节点从本地范围排除。源码位置表、业务分组和动作归属共用同一判定。独立子操作共用外层包装时，另保留其语义来源节点。路由与阻断语义的边界隔开外层应用和弹层。按钮下的 Text 仍单独保留，内部 InkWell 可通过 `find --class InkWell` 查到。设计取舍见 [ADR 0006](../adr/0006-control-capabilities.md)。

**输入能力与焦点。** 已启用且可编辑的输入框在聚焦前后都提供 `setText`，只读或禁用的输入框不提供该动作。`state.focused` 单独记录焦点状态。在[已验证的 Flutter 3.47.6 中](../research/flutter.md#9-控件能力动作归属与触摸命中)，`RenderEditable` 仅在已聚焦且非只读时注册 `onSetText`。采集器结合输入框语义、启用状态和 `RenderEditable.readOnly` 判断编辑能力，通过 `hasFocus` 读取焦点，采集时不改变焦点或唤起键盘。见表单与焦点验收。

**滚动容器与动作。** 语义中有滚动位置或滚动动作时，采集器标记 `state.scrollable: true`。控件已启用且语义提供上、下、左、右任一方向的滚动动作或 `scrollToOffset` 时，动作列表才包含 `scroll`。滚动边界验收中，空列表和短列表只有容器标记，长列表到达末尾后仍可反向滚动。

部分视口把滚动信息放在没有独立 Element 的子语义节点上。遍历完当前 Element 的子树后，采集器检查当前语义节点的直接子节点。如果子节点带有滚动位置、尚未采集且未合并到父节点，采集器就用它的语义补充滚动容器的状态和动作。长列表的 `scroll` 归属 ListView，各列表项的 `click` 仍归属各自的按钮。

**业务分组。** 本地创建的 `StatelessWidget` 或 `StatefulWidget` 至少有一个本地创建的直接子节点，且子树中至少有两个内容节点时，可标记为 `role: "group"`。内容节点包括 `Text`、带动作的节点、禁用节点和声明了 `checked` 的节点。这些节点自身不作为分组。分组只影响压缩展示，完整树保留原层级。

**遮挡。** 采集器独立登记触摸监听器、手势处理器和吸收触摸的绘制对象。对可见控件的可见矩形中心调用 `hitTestInView`。路径缺少目标绘制对象时，在与目标的共同祖先之前查找遮挡者。直接命中时写入 `visibility.byId` 和 `inferred: false`。吸收触摸的 `RenderAbsorbPointer` 自身不加入路径，按首个命中对象与子对象的空间关系推断，标记 `inferred: true`。透明控件和禁用控件即使没有动作也可拦截触摸。中心点落空且找不到遮挡者时不标记遮挡。见[原型对照](../research/flutter.md#9-控件能力动作归属与触摸命中)。

**原生子控件的遮挡。** 挂载点中心的 `blocked` 仅描述该点。采集时，Dart 在挂载点与 Flutter 候选遮挡区域的交集中心检查命中路径，同一快照内复用同坐标的结果。若上层只覆盖候选区域的一部分，继续检查剩余矩形，避免遗漏中心重合的下层遮挡者。命中路径仍包含挂载点时，该点可穿透。对加入路径的 `translucent` 监听器，采集时按局部命中测试的返回值排除只观察事件的监听器。宿主在所属引擎内解析遮挡者编号，用裁剪后的屏幕范围与具体原生后代求交，写入 `touch.blockerIds`。该过程复用原有快照回包，无需向 Dart 查询每个原生后代。点击时沿用[统一选点规则](ui-input.md)。

Android 和 iOS 统一保留完整的 `bounds`。普通节点部分露出时，Dart 也通过 `flutter.clipRect` 传递裁剪。宿主将其映射到屏幕，与原生视口及节点边界求交，把有效范围写入 `touch.clip`。合并后移除局部裁剪，`mobileuse-daemon` 只对 pt 记录换算一次。引用点击直接复用[统一选点](ui-input.md#选点和坐标)及宿主输入后端。

### Widget 创建位置

[位置采集器](../../sdk/flutter/mobileuse_flutter/lib/src/widget_sources.dart)在同一次同步采集内通过 Inspector 的诊断序列化委托批量读取创建位置。未启用创建追踪时位置表为空。每个引擎单独对文件和调用位置去重，节点按前序编号关联位置，位置编号 0 表示该节点自身缺少位置。Android 的嵌套节点和 iOS 的扁平节点共用这一规则。

采集器从 `TextButton.icon` 和 `CupertinoSearchTextField` 在库内创建的子控件读取源码目录，每个 isolate 只缓存目录 URI。拿不到某个库的创建位置时，该库沿用 Inspector 的本地判定。

两端解码时校验表内索引及节点对应关系，重编号前记录父子关系。虚拟句柄共享本次采集的位置表，沿父链组装[调用位置](runtime.md#flutter)。查询时重新核对原 Element 身份，读取当前 Widget 及祖先的标记。位置表只用于 SDK 取证，普通树和落盘文件不包含此表。

## 4. Android 回填

[FlutterProvider](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/FlutterProvider.kt) 使用[通用异步回填机制](ui-snapshot.md#异步子树与失败处理)。挂载节点保留 `origin: "view"`，Dart 后代使用 `origin: "flutter"`。

1. 记录 `FlutterView`、当前引擎、宿主变换与裁剪上下文，通过 `ctx.deferReply` 立即发出 `snapshot`。回包在请求仍活跃时于 `Dispatchers.Default` 解码节点树和位置表，取消后的迟到回包在解码前丢弃。
2. 回到主线程，检查采集仍有效、宿主仍挂载且引擎对象未更换。先为所有 Dart 节点分配 SDK 本地编号，再改写节点编号和 `visibility.byId`，允许遮挡者位于遍历顺序的后方。
3. `ViewGeometry.map` 将局部物理像素映射到屏幕。保留 Dart 的隐藏状态，其他有效矩形优先应用宿主裁剪、透明度和遮挡关系。
4. 将 Dart 节点的裁剪区域映射到屏幕，与 Android 宿主裁剪区取交集。用这个交集判断原生后代移出视口的方向，再与挂载点布局矩形相交，得到原生子树的有效裁剪区。回填写入完整布局坐标，移除通道内部的 `flutter.clipRect`。
5. 先在所属引擎的 `platformViewsController2` 上调用 `getPlatformViewById`，未找到时再查询同一引擎的 `platformViewsController`。`ViewGeometry.mount` 按目标矩形和实际尺寸定位、缩放原生子树，交回 `snapshotChild`。每个挂载点内按 View 去重。两个引擎都使用 ID 0 时，查找范围仍各自独立。

Dart 端按 Element 身份分配编号，仅弱引用原对象。通道响应包含 isolate、视图、采集序号与 Element 编号的对应关系，并列出仍挂载的对象。原生端按宿主和稳定标识复用引用，核对引擎与挂载关系，按仍存活的标识清理失效映射。每次重读当前绘制对象、裁剪和遮挡。当前不采集 Navigator Route 层级，也不按路由版本重试。

## 5. iOS 回填

[FlutterProvider](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/FlutterProvider.swift) 接入 `MobileUseUIKit` 的异步 `SnapshotContext.deferReply` 与延迟树缝合机制。挂载节点保留 `origin: "uikit"`，跳过 `FlutterView` 的内部合成子视图（如 `ChildClippingView`、`FlutterOverlayView`），Dart 后代使用 `origin: "flutter"`。

1. 通过响应者链（`view.next as? FlutterViewController` 且 `controller.view === view`）认领 `FlutterView`，取得所属 `FlutterEngine`，并经 `engine.valuePublished(byPlugin: "MobileUsePlugin")` 获取该引擎专属的插件实例。插件已注册但未收到 `ready` 时立即返回 `NOT_FOUND: Flutter snapshot channel not ready`。
2. 遍历时通过 `ctx.deferReply` 立即发出 `snapshot(unit: "pt", flat: true)` 请求。Dart 按前序发送带 `parentId` 的扁平节点表，[FlutterSnapshotDecoder](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/FlutterSnapshotDecoder.swift) 在工作线程逆序重建子树并恢复兄弟顺序，JSON 嵌套深度与 Element 树深度无关。取消时结束通道等待，迟到的回包不再触发解码。
3. 回到主线程，检查采集仍有效、宿主仍在窗口内且引擎未更换。按显式栈预注册全部 Dart 节点虚拟句柄，再将局部 `pt` 矩形经 `host.convert(_:to:screenSpace)` 映射到屏幕 `pt`，换算 `visibility.byId` 并按宿主裁剪区更新可见性。`includeHidden=false` 时，解码阶段移除隐藏子树，回填阶段清除指向已过滤遮挡者的 `blocked` 标记。
4. 通过薄 ObjC 层 [MobileUseFlutterObjC.m](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/MobileUseFlutterObjC/MobileUseFlutterObjC.m) 在 `+load`（并在插件注册时幂等兜底）拦截 `FlutterPlatformViewsController` 的 `registerViewFactory:withId:gestureRecognizersBlockingPolicy:`，用代理包装公开协议 `FlutterPlatformViewFactory`（透传可选 `createArgsCodec`），在 `createWithFrame:viewIdentifier:arguments:` 中按 controller 关联的弱引用表记录 `viewId -> FlutterPlatformView`，并在 `onDispose:result:` 与 `reset` 时清理记录。查询时只读读取该表，不调用带写入副作用的 `platformViewForId:`，也不触碰引擎私有 C++ 容器。每个挂载点内按实例去重，双引擎同为 ID 0 时相互隔离。
5. 当 `UiKitView` 滑出视口外时，Flutter iOS 引擎会将内嵌 `UIView` 移出窗口层级（`window == nil`），直接转换坐标会归零且未布局子视图宽高为 0。回填时将映射后的屏幕矩形作为 `TraversalContext.mountedFrame` 传入，并将挂载点的 `offscreen` 状态向原生后代传播。原生子树保留 UIKit 遮挡检测。
6. 对可见 Flutter 节点以宿主 `FlutterView` 为 owner 登记到 [Occlusion](../../sdk/ios/Sources/MobileUseUIKit/Occlusion.swift)，在全部延迟子树缝合后统一执行 `windowHitTest`，检出原生兄弟视图或更高层级 `UIWindow` 对 Flutter 节点的遮挡。

## 6. Dart 代码执行（eval）

### 插件能力与连接

原生 SDK 定义 `FlutterEvalService`，应用注册实现后才在握手中声明 `runtime.flutterResolve` 与 `runtime.flutterRelease`。命令参数见 [eval](../../.agents/skills/mobileuse/references/eval.md)，实验依据见 [Flutter 对象探针](../research/flutter-runtime-probe.md)。

- Android 通过 `ServiceLoader` 加载 [AndroidFlutterEvalService](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/AndroidFlutterEvalService.kt)。[MobileUseBridge](../../sdk/android/mobileuse-flutter/src/main/kotlin/io/github/mimichunterz/mobileuse/flutter/MobileUseBridge.kt) 维护进程内活跃引擎，供无绑定求值和多引擎检测使用。
- iOS 的 [MobileUsePlugin](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/MobileUsePlugin.swift) 注册 [FlutterEvalBridge](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Sources/mobileuse_flutter/FlutterEvalBridge.swift)。若首次注册晚于连接建立，[SimulatorServer](../../sdk/ios/Sources/MobileUseTransport/SimulatorServer.swift) 会关闭原会话，重连时重新声明能力。此时需要重新查询节点引用。

### 目标复核与临时引用

`evalResolve`、`evalRelease` 和 `evalClose` 复用 `io.github.mimichunterz.mobileuse/tree` 通道。原生服务传入强类型参数，生成的调用对象绑定方法名、请求编码和结果解码。

原生 SDK 在转发时附上会话编号。解析 `@ref` 时，由原生主线程复核宿主挂载状态与引擎代次，再向所属引擎传递 Dart `elementId`。无目标且存在多个活跃引擎时，原生服务释放探测用的临时引用，返回 `AMBIGUOUS` 并列出候选 Isolate。

[Dart 桥接](../../sdk/flutter/mobileuse_flutter/lib/src/eval_bridge.dart)对每次求值分配带有效期的 `pinId`。节点目标校验 `element.mounted`，保存 `self`、`state`、`widget` 和 `renderObject`。对象目标从当前会话的弱引用表取得实例。无目标时仅保留登记闭包所需的条目。

使用过 Dart 求值的 SDK 连接关闭时，原生服务向各就绪引擎发送 `evalClose(session)`。Dart 仅在编号匹配时清除旧对象表、待执行闭包并结束等待。新会话先到达时也会完成清理，延迟到达的旧关闭通知不会影响新请求。

### `mobileuse-daemon` 短连接双模式执行

```mermaid
sequenceDiagram
    participant M as mobileuse-daemon
    participant SDK as 原生 SDK + Dart 桥接
    participant VM as Dart VM Service / DDS
    participant FS as 本地 frontend_server
    M->>SDK: runtime.flutterResolve（iOS 先校验前台）
    SDK-->>M: vmServiceUri, isolateId, pinId
    M->>VM: HTTP Upgrade /ws（探测 302 跟随 DDS，无 302 时发 Close 帧）
    M->>VM: WebSocket 建连 + streamListen("Service")
    M->>VM: getIsolate / getObject（解析临时引用、目标变量与声明库）
    alt 存在外部 ServiceRegistered(compileExpression)
        M->>VM: evaluate（协同复用外部编译器）
    else 无外部编译器（独立模式）
        M->>FS: 提取/直读 kernel_blob.bin + 合成 package_config.json + 初始化
        M->>VM: registerService("compileExpression") + evaluate
        VM-->>M: compileExpression 回调
        M->>FS: compile-expression（单行折叠）
        FS-->>M: 增量 Kernel 字节
    end
    VM-->>M: 闭包登记结果
    M->>VM: ext.mobileuse.eval(isolateId, pinId, timeoutMs)
    VM->>SDK: 取出并执行异步闭包
    SDK-->>VM: 等待完成并编码返回值及句柄
    VM-->>M: EvalValue 或错误
    M->>VM: 关闭短连接
```

`evaluate` 在选定库中编译并登记闭包，保留对私有成员的访问。守护进程随后通过同一连接调用 Debug 插件注册的 [`ext.mobileuse.eval`](../../protocol/schema/eval.ts)。扩展只允许领取一次，在目标 UI Isolate 等待完成，通过生成的 `EvalDataWriter` 和现有显式栈编码完整结果。只有第二个请求发出后，片段才可能产生业务副作用。

编译失败或执行中断时，守护进程通过 `runtime.flutterRelease` 释放待执行的闭包或结束等待。iOS 应用在后台时，守护进程等原连接报告回到前台再发送释放请求。若原连接先关闭，则由 `evalClose` 清理。临时引用过期和执行超时也会清理对应的状态。Dart 收到取消或达到截止时间后，迟到结果不再编码，原 Future 仍可能继续写入。

- **双宿主传输与前台约束**：Dart VM Service 不挂起目标进程，执行期间无需暂停 `AppLink` 心跳。Android 经 `AdbForwards` 开闭临时 `tcp:0 -> tcp:<devicePort>` 转发，后台可用；iOS 模拟器直连 `127.0.0.1:<port>` 并原地读取 `App.framework/flutter_assets/kernel_blob.bin`，但必须在触发任何解析与端口探测前通过 `requireForeground` 校验前台，后台直接返回 `APP_NOT_FOREGROUND` 保护挂起进程的 `vm-service` 隔离体。
- **独立模式取包。** Android 以安装路径、文件大小和修改时间识别 APK。为兼容 API 24，缓存未命中时通过 `adb shell -T cat` 读取安装包，核对字节数后再提取 Kernel。[Kernel 解析器](../../packages/mobileuse-daemon/src/eval/flutter-kernel.ts)按每个库的 `fileUri` 索引读取源码路径，结合包导入 URI 和库语言版本重建 `package_config.json`，无需本地应用源码。
- **多版本 SDK 自动匹配。** 独立模式通过 `getVM().version` 与 `kernel_blob.bin` 头部格式版本号扫描 `MOBILEUSE_FLUTTER_ROOT`、`FLUTTER_ROOT`、`PATH` 与 FVM/版本管理器目录，纯文件匹配对应 `frontend_server_aot.dart.snapshot`。同一设备和应用按安装指纹与工具链复用编译进程。VM 短连接关闭时取消未完成的编译回调，最后一个使用者释放进程后才开始空闲计时。重新安装后，只回收该设备和应用下已失效且无进程使用的缓存。

## 7. 历史记录

[引用点击对照](../research/ui-input.md#flutter-双宿主引用点击)记录两端的实际落点、回调和引擎重建结果。

[Flutter 设备报告](../research/tree-output.md#离线对照)可对照截图、YAML 和完整 JSON。局部滚动列表同时验证原生控件完全可见、部分裁剪与整组移出视口三种情况。双引擎用例检查同编号原生视图的归属，重建用例让新引擎延迟 11 秒初始化自定义 Binding 和 Zone，切页用例核对旧记录与新引用。iOS 16.0 和 26.5 的历史报告覆盖与 Android 相同的 17 个场景，另有一个 UIKit 浮层遮挡 Flutter 的场景。
