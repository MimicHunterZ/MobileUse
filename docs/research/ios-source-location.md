# iOS 源码定位调研

> 本文记录 `8210b65` 上的原型与接入建议。iOS 模拟器已支持[源码定位](../architecture/runtime.md#ios-模拟器)。按 [ADR 0017](../adr/0017-session-node-references.md)，SDK 通过[会话内的 `localId`](../../sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift) 复核原目标，再查询来源。

当时建议沿用 [`mobileuse locate @ref`](../../.agents/skills/mobileuse/references/locate.md)，先返回快照中可核对的页面、组件和标识。有匹配的构建产物时，再给出自定义类型声明和方法定义。UIKit 的创建、属性写入和 SwiftUI 的控件调用各需独立证据，结果应写清行号指向什么。

这与 [#35](https://github.com/MimicHunterZ/MobileUse/issues/35) 优先提供结构信息、按需记录修改历史的取舍一致。以下为调研建议，沿用 [ADR 0004](../adr/0004-build-only-integration.md) 的接入边界，宿主业务代码无需手工添加标记。

[双版本原型](#双版本原型)已验证 SwiftUI 调用位置和 Storyboard、XIB 原始声明行可以随编译标记进入实际快照。验证范围为独立 Debug 示例，当时 iOS 的正式定位命令尚未接入。

## 从一个引用能查到什么

2026-12-19，仓库基线 `8210b65`，Apple Silicon、Xcode 26.6、Swift 6.3.3、iOS 26.5 模拟器。使用已安装的 Mixed Debug 示例、对应 SwiftPM 产物和本机 CLI。该示例构建于 [Demo 迁移](https://github.com/MimicHunterZ/MobileUse/commit/41c57ce)前，表中涉及的语句已和当前源码逐行核对。下表沿用本次实验快照中的编号。当时对 `@5` 执行 `locate` 返回 `UNSUPPORTED`，行号来自独立实验。

| 快照中的目标 | 直接读取的归属 | 独立查到的源码 |
|---|---|---|
| `@5 UIButton`，标识 `save` | 根视图 `@4`，页面 `@477 UIViewController`，没有自定义控制器名 | [Host.swift](../../demos/ios/Sources/Host/Host.swift#L27) 第 27 行创建按钮，第 28 行设置标题，第 29 行设置标识 |
| `@253`，标识 `outer` | 动作落在 `AccessibilityAttachmentModifier`，祖先 `@248 ControlsPanel` | [Mixed.swift](../../demos/ios/Sources/Host/Mixed.swift#L75) 第 75 行声明组件，第 78 行定义 `body`，第 88 行创建按钮，第 90 行附加标识 |
| `@245 UIButton`，标识 `star` | 位于 `ControlsPanel → Panel → UIViewController` 内，最近页面根为 `@33` | [Mixed.swift 第 48 行](../../demos/ios/Sources/Host/Mixed.swift#L48)在 `makeUIViewController` 中创建按钮，使用 `UIAction` 闭包 |
| `@415 UILabel`，文字 `Raised` | 位于 `LayersPanel → NativeTitle` 内 | [Mixed.swift 第 27 行](../../demos/ios/Sources/Host/Mixed.swift#L27)定义 `makeUIView`，第 28 行创建标签。[第 99 行](../../demos/ios/Sources/Host/Mixed.swift#L99)调用 `NativeTitle`，该组件在同一文件内多次复用 |

[UIKitSnapshot](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift) 已采集页面根、类名、标识和视图父子关系。[SwiftUIProvider](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift) 能读取原始类型，但输出时缩为短名，还会把按钮动作归到带标识或布局的节点。[混排挂载](../architecture/ui-snapshot.md#swiftui)可能将标识转交原生控件。应保留最近的自定义组件及其外层页面，区分节点自身与所属组件。表中 `outer` 的第 88 行由读源码核对，当时的树只能沿祖先找到 `ControlsPanel`。

## 无需拦截调用的源码查询

优先试验 Swift 编译索引。用 Xcode 自带的 [libIndexStore](https://github.com/swiftlang/indexstore-db) 读取编译单元依赖的记录，按[符号标识、定义、调用和行列](https://github.com/swiftlang/llvm-project/blob/next/clang/include/indexstore/indexstore.h)查询。实测 Mixed 的记录包含 `ControlsPanel` 定义 `75:16`、`body` 定义 `78:9`、按钮初始化 `88:13`。当前路径的 UIKit 编译记录也能读出 `Host.swift:27:22` 和 `28:16` 两个调用。相同源文件在不同编译条件下有不同记录，未启用的分支可以为空。只按文件名扫描整个索引会混入历史结果。

关键是把运行时类型对应到构建中的符号。对 Mixed 的四个私有 Swift 类型做了以下对照。

- 在 LLDB 中读取 `ControlsPanel` 类型元数据，`Swift._mangledTypeName` 返回 `4Host10$100fce78cyXZ13ControlsPanelV`，其中包含本次加载的地址。索引中对应的 USR 是 `s:4Host13ControlsPanel33_9CB0D99C9787490FC4881FC343896F29LLV`。两者无法直接比较。
- 该构建中 `ControlsPanel` 元数据相对镜像基址的偏移为 `0x12e0c0`。用 `nm` 按地址找到的元数据符号以 `LLVN` 结尾，和 `body` getter 及索引定义共享私有类型标识。`NativeTitle`、`Panel`、`LayersPanel` 也能在符号表找到对应的静态元数据。对元数据地址运行 `atos` 只得到类型名，改用 getter 的代码地址才得到第 78 行。
- 建议原型先验证同一构建中非泛型类型的元数据、方法符号与索引定义能否唯一关联。泛型实例、嵌套类型、同名私有类型、动态生成的类及缺失符号需分别验证。遇到歧义时列明候选和来源，保留结构信息。避免将 Swift 符号后缀替换当作通用 USR 转换规则。

UIKit 还可查询 [target-action 的 selector](https://developer.apple.com/documentation/uikit/uicontrol/actions%28fortarget%3Aforcontrolevent%3A%29)，结合目标类、[方法实现地址](https://developer.apple.com/documentation/objectivec/method_getimplementation%28_%3A%29)或索引查找处理函数。处理函数、注册动作、创建控件是三个位置。`UIAction` 闭包没有可直接套用的业务 selector。Storyboard/XIB 可先提供[控制器的 nib 名](https://developer.apple.com/documentation/uikit/uiviewcontroller/nibname)、类名、标识和 outlet 作为搜索线索。精确到声明行时使用下文的编译标记。

## UIKit 创建和修改历史

在同一进程对同一个 `UIButton` 做对照。启动前通过 `SIMCTL_CHILD_MallocStackLogging=1` 开启[分配栈记录](https://developer.apple.com/videos/play/wwdc2024/10173/?time=960)。在 `-[UIButton setTitle:forState:]` 入口用 LLDB 读取接收者和返回地址，记录镜像加载基址后分离调试器。用 `malloc_history <pid> -fullStacks <接收者地址>` 查到分配栈，首个宿主帧为编译器生成代码，下一帧对应第 27 行。标题写入现场对应第 28 行。这个实验验证了两种来源，当时 SDK 尚未自动记录创建栈。

以下地址仅用于复核本次产物。重启后需要重新取得加载基址和地址。

```sh
xcrun dwarfdump --uuid "$binary" "$dsym"
xcrun atos -arch arm64 -o "$dsym/Contents/Resources/DWARF/Host" -fullPath \
  -l 0x1043b8000 0x1043baad4 0x1043bab2c
```

- 常规查询无需附加调试器。分配栈需在事发前启用，本次单次 `malloc_history` 查询约 10 秒，适合作为对照。若需要属性历史，可选在 Debug 启动时拦截初始化与指定 setter，在对象上分别保存创建栈和各属性最近一次写入栈。按钮还需区分状态。查询时才开记录无法还原此前的写入。
- 采集时冻结对应记录，避免刷新、异步赋值或 Cell 复用后读到新内容的写入。只保留调用地址和镜像身份，按需交给 `mobileuse-daemon` 符号化。要实测冷启动、滚动、持续更新的 CPU 与内存开销，再决定拦截范围。动态断点的用途见 [ADR 0009](../adr/0009-mobileuse-daemon-managed-native-debugging.md)。
- [符号化](https://developer.apple.com/documentation/xcode/adding-identifiable-symbol-names-to-a-crash-report)按每帧所属镜像、架构和地址计算。Debug 可使用保留调试信息的本机构建产物，有单独 dSYM 时[校验 UUID](https://developer.apple.com/documentation/xcode/building-your-app-to-include-debugging-information)。还需考虑 [`.debug.dylib`](https://developer.apple.com/documentation/xcode/understanding-build-product-layout-changes) 和业务 Framework。实测已安装的 Host UUID 以 `5FA715B9` 开头，另一份同名 Mixed 产物以 `04A8CF6F` 开头。即使 UUID 匹配，`atos -fullPath` 仍返回迁移前的 `e2e/ios/Sources/Host`。输出应区分构建时路径和已核对的当前工作区路径。

## SwiftUI 控件调用

[SwiftUISample](../../demos/ios/Sources/Host/SwiftUISample.swift#L10) 的两个 `Button("Save")` 使用相同初始化方法。编译索引和下列 SIL 输出分别给出 `10:13` 和 `13:13`。第一个按钮的修饰器延伸到第 12 行。编译器给调用指令附带了调试位置，传给初始化器的是标题、动作和类型信息。

```sh
sdk=$(xcrun --sdk iphonesimulator --show-sdk-path)
xcrun swift-frontend -emit-silgen -Onone -g -emit-verbose-sil \
  -sdk "$sdk" -target arm64-apple-ios15.0-simulator -module-name Host \
  -D DEMO -parse-as-library "$PWD/demos/ios/Sources/Host/SwiftUISample.swift" |
  rg 'function_ref .*6ButtonV.*_6action'
```

实验基线使用 `SWIFTUI_VIEW_DEBUG=63`。[现行启动代码](../../sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m)默认设为 `511`，保留宿主预设值。本机 SDK 的 `SwiftUICore.swiftinterface` 第 14615–14658 行列出 `_ViewDebug.Property` 的九项属性，包含类型、值、几何、环境等，未提供调用文件、行列或指令地址。仅扩大记录掩码没有可直接读取的源码字段。按标题、兄弟次序或宿主地址匹配无法可靠区分重复控件。

## 双版本原型

基于同一工作区复制 iOS SDK，在独立 SwiftPM 工程编译原始与带标记的两套输入。目标为 `arm64-apple-ios15.0-simulator`，使用 Xcode 26.6、Swift 6.3.3、iOS 16.0 和 26.5 模拟器。两组均带相同的采集探针。用真实 CLI 采集完整树，从每次 `snapshotPath` 的 JSON 按引用查实验字段。未修改宿主原始文件，也未用文字、坐标或遍历顺序生成映射。

| 场景 | 两个版本的结果 |
|---|---|
| [两个 Save 按钮](../../demos/ios/Sources/Host/SwiftUISample.swift#L10) | 禁用按钮和可用按钮分别得到 `10:13`、`13:13`。按这一顺序，16.0 对应 `@28`、`@54`，26.5 对应 `@57`、`@9`。实际遍历顺序不同 |
| [混排与重复文字](../../demos/ios/Sources/Host/SwiftUILayout.swift#L56) | 按钮指向第 56 行，内部文字指向第 57 行。左右两个 Duplicate 分别指向第 60、61 行。原生 UILabel 的外层 Marker 指向第 63 行，原生对象自身未标记 |
| 条件分支与重排 | `mobileuse tap @ref` 点击 Flip 后重新采集。相同位置、相同文字的 Same 从第 11 行切换到第 9 行。两行列表视觉顺序互换，均指向第 14 行循环体 |
| [延迟加载](../../demos/ios/Sources/Host/SwiftUILayout.swift#L83) | 触发示例的 `SIGUSR1` 后，`scrollTo(10)` 使可见行从 0–4 切换到 10–14。采集到的行均指向 `83:29` |
| Storyboard | 两个无业务标识、同标题按钮分别指向第 12、19 行。首个按钮原有的 `tag=91` 与 `layer.cornerRadius=4` 均保留 |
| XIB | 同一文件实例化两次，四个同名标签依次指向第 11、14、11、14 行。跨行开标签取起始行。页面中由代码创建的同名标签无 XML 标记 |

每组每个系统采集 6 份快照，共 24 份。按系统和页面状态配对，逐组比较节点总数以及来源、简名、角色、文字、标签、标识、状态、边界、动作组合的出现次数。16.0 每组累计 801 个节点，26.5 每组 1,037 个节点，以上字段一致。另按控件状态、视觉顺序和点击后的页面结果独立核对源码行。未比较树中所有内部节点的顺序或测量性能。

### SwiftUI 调用位置

1. SwiftSyntax 在原始语法树读取表达式首个词法单元的行列。原型只处理样例中以 `Button`、`Text`、`Marker` 开头的独立表达式，保留原有修饰器，在完整表达式末尾写入独立的 `.environment` 值。在 [SwiftUILayout](../../demos/ios/Sources/Host/SwiftUILayout.swift#L56) 中，外层按钮与内层文字各有自己的位置。
2. 通过 `-vfsoverlay` 让编译器读取带标记的副本。首轮尝试透传内容的 `ViewModifier`，两个系统都没有读到该修饰器实例。改用自定义 `EnvironmentKey` 后，[SwiftUIProvider](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift) 从 `_ViewDebug.Data` 的环境中读到标记。
3. 16.0 的部分按钮使用外层布局节点承载动作，该节点没有位置，内部手势记录也可能省略环境。只在记录缺少整个环境时沿用上级环境，识别手势与动作时将有效位置写给原有动作所属节点。两版均通过。环境值可以传给框架内部的后代，需区分直接标记的表达式与继承的外层调用，避免将每个子节点都报告为独立创建点。

构建中观察到两类失败。SwiftPM 使用 `/private/tmp/…` 作为输入时，写成 `/tmp/…` 的覆盖规则未命中，编译成功但没有标记。只替换副本内容且保持覆盖文件路径不变时，增量编译复用了旧对象文件，链接时仍引用已移除的修饰器。改用编译器实际输入路径、变更覆盖文件路径后通过。正式接入需跟踪生成输入和编译依赖，验证 Xcode 增量构建、断点行列、返回类型受限的表达式和 Release 产物。

### Storyboard 与 XIB 声明位置

在原始 XML 上用 SAX 读取控件开标签行与文档内对象 ID。在 Debug 副本的 `userDefinedRuntimeAttributes` 中追加专用字符串属性，保留原有属性。使用 `ibtool --target-device iphone --minimum-deployment-target 15.0 --compile` 分别生成 storyboardc 与 nib。加载时由 UIView 的 Objective-C 可见属性通过关联对象保存文件、行和对象 ID。[UIKitSnapshot](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift) 只读取当前对象自己的标记，避免动态子视图继承父级 XML 行号。

该方案依赖编译资源和对应属性实现一起进入 Debug 包。原型覆盖 UIView、UIButton、UILabel，尚需验证自定义控件、资源包、本地化变体、属性名冲突及 Release 隔离。

## 原型阶段的接入建议

1. 先在 [`SnapshotStore`](../../packages/mobileuse-daemon/src/snapshot/snapshot-store.ts) 的完整快照上验证结构查询。按 [父节点索引](../../packages/mobileuse-daemon/src/snapshot/snapshot-nodes.ts) 和页面 `rootId` 找最近页面，页面引用单独处理。自定义组件身份由 SDK 在解析时保留，避免守护进程猜测框架类名。Flutter 的 Widget 位置应由 [Dart 采集器](../../sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart)提供，当时只记录本地来源标志等信息。回挂的 UIKit 子树仍按原生节点处理。
2. 正式接入时沿用 [`ui.locate`](../../protocol/schema/ui.ts) 的代次与本地编号，扩展结果类型，区分归属、定义、构造调用、写入和处理函数。保持 [现有前台、连接、引用和对象存活检查](../../.agents/skills/mobileuse/references/locate.md)。[`SnapshotQuery`](../../packages/mobileuse-daemon/src/snapshot/snapshot-query.ts) 当时只支持 Android，iOS 的 [握手](../../sdk/ios/Sources/MobileUseTransport/SimulatorServer.swift)和[请求分发](../../sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift)只支持采集。SDK 与守护进程的契约需一起更新。
3. 每次采集新建 [`NodeRegistry`](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift)，首次 `beginSnapshot()` 后计数均为 1，当时的响应省略代次。建议用 `ui.getTree` 请求 UUID 标识该代，会话仅保留成功发布的一代、对象弱引用与按本地编号冻结的证据。新采集开始、断连时作废旧表，防止取消或迟到响应覆盖新表。`SwiftUINodeHandle` 只弱持有宿主，查询时不能按旧路径重找子视图。
4. 将双版本样例接到正式命令，补测树刷新、断连、对象释放、Cell 复用及未插桩场景。涉及本机符号化时另验缺失产物、UUID 不匹配、旧路径和重复定义。UIKit 的属性修改历史可独立评估。
