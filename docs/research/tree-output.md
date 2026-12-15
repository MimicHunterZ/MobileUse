# 快照展示压缩调研

2026-12-15，MobileUse `main`，提交 `3414463`。本文保留历史实验、反例和未采用的方案。实现规则与验收条件统一见[单次快照压缩](../architecture/tree-compression.md)。早期的编号简写、文本合并、按具体组件类型决定去留等设想未采用。

## 信息缺失

[Android 报告](../../e2e/mobileuse-android-demo-review.html#A20) A20 的 `snap_20` 中，默认输出是：

```yaml
- ChartBar @347 [click]: "一季度"
- ChartBar @348 [click]: "二季度"
```

同份完整 JSON 还有 `value="40/100"` 和 `value="85/100"`。在 2,251 个展示节点中，5 个节点同时具有不同的非空 text 和 value，另三个来自 CheckBox 和 Switch。建议 text 与 value 不同时显式保留两者，避免按字符串推断状态。新视图示意如下。

```text
ChartBar@347 click value="40/100": "一季度"
ChartBar@348 click value="85/100": "二季度"
```

[展示实现](../../packages/mused/src/tree-service.ts#L55-L71)按 text、value 顺序只取首个非空字段，并对长文本取前 160 个码点、标出原长度。滚动属性参与节点保留，[元数据输出](../../packages/mused/src/tree-service.ts#L96-L161)未单列 scrollable。本轮实验基线中，单独的 selected、checked、focused、testId 或 ext.gesture 也不构成独立保留条件。应逐项核对这些信息在归约前后是否仍能定位。下文的可逆性以当前 YAML 为基准，完整数据以 [snapshotPath](../commands/tree.md) 为准。

## 与 Codex Computer Use 对照

在 iPhone 17 Pro 模拟器 iOS 26.5 的 Ice Cubes `#video` 页面，通过电脑插件读取 Simulator 原生窗口。以下为去除账户信息后的格式示例。

```text
7 pop up button Secondary Actions: Cancel, …, 回复, 转嘟, 喜欢, 分享嘟文链接, status.action.context-menu
11 pop up button Description: #video, Secondary Actions: Cancel
12 button Description: 添加账户, ID: person.badge.plus, Secondary Actions: Cancel
```

首次读取包含窗口、菜单、焦点及工具栏。应用区域按编号、角色、名称和额外动作组织，帖子正文未显示，多行重复 Cancel。第二次读取报告 Removed element IDs: 6-10，并以 + 标记新增节点，编号从 31 开始。插件返回的接口说明允许用 disableDiffing 请求全树。这里只观察了 macOS 窗口 AX 输出，无法推定内部筛选算法。

MobileUse 本地缓存同一页面的 snap_41 重放后有 86 行，包含页面根、跨框架宿主和正文等内容。两次采集时间不同，只对照结构。可借鉴单行展示和后续差量读取。当前 [引用生命周期](../adr/0001-current-snapshot.md)规定刷新时旧引用失效，跨快照差量需要可靠匹配、重新标注当前引用，匹配有歧义时应返回完整视图。建议先独立评估单次输出。

## 离线对照

读取六份设备报告内嵌的 `cases[].states`，每个状态使用同一份 full 和 yaml。将 full.tree 作为 roots、沿用原 snapshotId 与报告路径，通过 [serializeTreeYaml](../../packages/mused/src/tree-service.ts#L214) 重放，去除首尾空白后 171 份均一致。按 Unicode 码点计字符，使用 js-tiktoken 1.0.21 的 o200k_base 对每份输出单独编码后求和。报告使用文件名代替绝对路径。样本中有跨版本重复场景，数字用于比较格式。

| 报告 | 状态数 | YAML token | 紧凑文本 token |
|---|---:|---:|---:|
| [Android](../../e2e/mobileuse-android-demo-review.html) | 54 | 11,818 | 11,298 |
| [Flutter Android](../../e2e/mobileuse-flutter-demo-review.html) | 25 | 6,294 | 5,641 |
| [Flutter iOS 16](../../e2e/mobileuse-flutter-ios-16.0-review.html) | 26 | 7,676 | 6,937 |
| [Flutter iOS 26.5](../../e2e/mobileuse-flutter-ios-26.5-review.html) | 26 | 7,688 | 6,953 |
| [iOS 16](../../e2e/mobileuse-ios-16.0-review.html) | 20 | 5,739 | 5,193 |
| [iOS 26.5](../../e2e/mobileuse-ios-26.5-review.html) | 20 | 5,754 | 5,238 |
| 合计 | 171 | 44,969 | 41,260 |

实验从原 YAML 逐行转换。用每层一个制表符替代列表缩进和短横线。对类名仅含 ASCII 字母、数字、下划线、点或美元符，且元数据无双引号和内部右方括号的标准节点行，将类名与 @ref 相连、移除元数据外括号，末项为 +N folded 时移至引用后写作 +N。复杂行保留原字段写法。以下两行来自 [Flutter 表单](../../e2e/mobileuse-flutter-demo-review.html#form)。

```text
FilledButton@861+37 click:
	Text@899+1: "提交"
```

实测字符从 152,208 降至 107,888（29.1%），估算 token 降低 8.2%。逐份逆转换均得到原 YAML。此实验未加入补显 value 的成本。正式实现宜从 DisplayNode 直接生成，处理任意类名、引号、冒号和换行，并验证模型可准确提取 @861。该语法为独立文本，制表符缩进不兼容 YAML。

- 只换缩进和列表标记得到 43,523 token，减少 3.2%。改为数字在前且省略 @ 的紧凑文本得到 40,022 token，减少 11.0%，需要调用方重新拼接引用。
- 1,506 个展示节点带 folded。直接移除计数的对照为 39,899 token，损失各节点的折叠数量，与 [ADR 0002](../adr/0002-tree-output-and-offscreen-nodes.md) 冲突。
- 另一次实验使用制表符和 ^N 表示折叠数，将唯一的简单 Text 叶子用 > 接到父行，减少 322 行，合并前后均为 43,012 token。40 个节点的 hint 与直接子文本相同，合并时仍需区分输入提示和实际内容。

## 保留边界
### SDK 已处理的语义与合并风险

建议仅在展示时聚合文本，保留原节点及引用。完整树仍供搜索、局部展开和遮挡分析使用，符合 [ADR 0003](../adr/0003-preserve-ui-node-structure.md)。

| 框架 | 采集行为 | 进一步合并的风险 |
|---|---|---|
| Android View | 普通 View 优先读取原生文本和描述，以无障碍字段补缺，省略与文本相同的标签。虚拟子节点也可独立进入树。[ViewProvider.kt 第 123–170 行](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewProvider.kt#L123-L170) | 跨节点按字符串去重会丢失同名控件或虚拟节点的定位信息。 |
| Compose | 从未合并语义根递归读取已放置节点，逐个输出动作、状态和 testTag，未输出 `mergeDescendants` 标志。[ComposeProvider.kt 第 40、92–101、176–200 行](../../sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeProvider.kt#L40) | 仅凭快照无法准确还原开发者指定的合并范围。可用 [A21 示例第 504–509 行](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoCases.kt#L504-L509) 验证聚合后仍能按 `a21-merged-child` 找到子文本。 |
| UIKit | 按钮已有标题时省略其标题标签的重复文本。祖先已作为可点击的无障碍元素时，非独立无障碍子节点仅凭按钮或链接特征不会重复声明点击，独立控件事件和单击手势仍生效。[UIKitControl.swift 第 44–61、78–96 行](../../sdk/ios/Sources/MobileUseUIKit/UIKitControl.swift#L44-L96) | 按祖先可点击统一吞并后代，会隐藏独立操作。 |
| SwiftUI | 按钮动作优先归到带标识的节点，其次归到有布局的节点。独立手势写入绑定节点的 `ext.gesture`，非按钮的 `actions` 为空。[SwiftUIProvider.swift 第 653–669 行](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L653-L669)、[第 872–899 行](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L872-L899) | 按空动作表折叠可能掩盖手势及命中路径。将子文本作为按钮摘要时，应保留按钮的动作、边界与引用，并保留文本来源。 |

## 开发者布局和框架内部布局的识别

2026-12-15，在同一提交上离线重放。建议将“实现类在哪里定义”“实例由哪段代码创建”“是否值得展示”分别判断。类名、资源名和注册标识可以定位对象。没有创建证据时，将来源保留为未知。以下规则只用于评估，未改变默认树和协议。

### 复现实验

本机同级 `test_learn` 下使用 Signal-Android 的 `benchmark/signal-perf-29/{validation/live,live}`、wikipedia-ios 与 IceCubesApp 的 `mobileuse-ios-review.html`。另取本仓库 Android、iOS 16.0 与 26.5、Flutter iOS 26.5 验收报告，共 146 份。将每份完整 JSON 的 tree 作为 roots，用报告内的路径和编号重放 [serializeTreeYaml](../../packages/mused/src/tree-service.ts#L214)，忽略首尾空白后均与存档一致。

按 [buildDisplayTree](../../packages/mused/src/tree-compression.ts#L264) 得到展示节点集合，再加入其显式引用的遮挡者 byId。从完整树后序遍历，若子树包含集合成员则记为一条有效分支。以下只统计当前未展示节点，数量按快照内节点累计。手势、状态等本已被遗漏的节点须先单独校验，本实验用于比较候选范围，不是分类准确率。

| 样本 | 全树中未展示的候选 | 位于有效路径 | 进一步筛选 |
|---|---:|---:|---|
| Signal 20 份，Android View 有 testId | 5,027 | 539 | 147 个至少有两条有效分支，其中 130 个类名以 org.thoughtcrime. 开头 |
| Wikipedia 4 份，UIKit 有 testId | 4 | 1 | 有 13 个未带 testId 的 UIKit 分支点，按标识会漏掉这些分组 |
| IceCubes 2 份，SwiftUI 的 HStack、VStack、ZStack、LazyHStack、LazyVStack | 1,394 | 84 | 直接检查 Stack 的分支数得到 0，计入紧邻的 Tree 分支后得到 18 个候选 |

有效路径以外也包含隐藏、视口外及已整层折叠的分支。默认展示沿用既有可见性规则。查找指定节点时，可用原始树重新取路径，不依赖该节点已在默认树出现。

### Android View

布局声明位置、控件实现类和默认展示价值需要分别判断。当前 [ViewProvider](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewProvider.kt#L296-L304) 用 View ID 的资源条目名填充 `testId`，没有记录布局来源。[mused](../../packages/mused/src/tree-compression.ts#L56-L111) 对可见节点保留页面根、跨框架边界、有效内容和交互等信息，单独的 `testId` 不触发保留。

- [API 29](https://developer.android.com/sdk/api_diff/29/changes/android.view.View) 起可读取 [View.getSourceLayoutResId()](https://developer.android.com/reference/android/view/View#getSourceLayoutResId())。AOSP [View 构造函数](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-10.0.0_r1/core/java/android/view/View.java#L5200-L5215) 在调试属性开关外记录来源。[ResourcesImpl](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-10.0.0_r1/core/java/android/content/res/ResourcesImpl.java#L1305-L1310) 对空属性集和非系统 XML 解析器返回 `ID_NULL`（0）。API 26–28 或返回 0 时，来源记为未知。系统本身也使用 [XML 布局](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-15.0.0_r1/core/res/res/layout/screen_simple.xml#L24-L42)，[应用与依赖库会合并资源](https://developer.android.com/studio/projects/android-library#Considerations)，区分宿主与依赖 XML 还需该构建变体的资源来源记录。
- [B05](../../sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoCases.kt#L249-L255) 直接用 Kotlin 创建六层 `FrameLayout`。Signal v8.39.2 的 [chatHost](https://github.com/signalapp/Signal-Android/blob/a012ce59ad3838d4fa90c0e899cf4c59774abb6f/app/src/main/java/org/thoughtcrime/securesms/conversation/v2/ConversationFragment.kt#L1042-L1051) 同样由代码创建，承担 Fragment 根和层叠布局。两例都没有 XML 来源，[现有测试](../../packages/mused/src/tree-service.test.ts#L79-L98)要求折叠六层包装，页面根则要保留。
- Signal 本机历史样本 `benchmark/signal-perf-29/validation/live/A-bottom.{json,yaml}`（`snap_777`）中，Decor 下 AppCompat 外层的 `@271081` 与页面根 `@271093` 都是全屏、无 testId、无动作的 `android.widget.FrameLayout`，后者由 `pages[].children[].rootId` 标识。同一快照中，9 个[发出消息的 FrameLayout](https://github.com/signalapp/Signal-Android/blob/a012ce59ad3838d4fa90c0e899cf4c59774abb6f/app/src/main/res/layout/v2_conversation_item_text_only_outgoing.xml#L34-L69) 和 8 个[收到消息的自定义 ShrinkWrapLinearLayout](https://github.com/signalapp/Signal-Android/blob/a012ce59ad3838d4fa90c0e899cf4c59774abb6f/app/src/main/res/layout/v2_conversation_item_text_only_incoming.xml#L90-L106) 均由应用 XML 声明，带 `conversation_item_body_wrapper`，默认 YAML 未显示这些容器。例如 `@271418` 折叠后保留正文 `@271419`。历史样本未采集布局来源 ID，来源判断依据源码和层级对照。

建议遵循 [ADR 0003](../adr/0003-preserve-ui-node-structure.md) 保留完整结构。若需验证开发者声明的位置，可在 Debug 构建中核对 XML 合并来源，对代码创建的 View 另行记录创建位置。布局来源只辅助定位，默认折叠仍按页面边界与节点语义判断。

### UIKit

[UIKitSnapshot](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift#L344-L393) 采集 subviews 及标识，标识还可能来自 SwiftUI 挂载。通过 [Bundle(for:)](https://developer.apple.com/documentation/foundation/bundle/init(for:)) 可定位类所属的映像资源包。项目用普通 UIView 搭布局时，实例仍具有 UIKit 的类型，如 [Controls.swift 中的 wrapper](../../e2e/ios/Sources/Host/Controls.swift#L106-L115)。Apple 对 [subviews](https://developer.apple.com/documentation/uikit/uiview/subviews) 特别说明系统复合控件的内部结构可能变化。

Wikipedia 本机源码 0ef95c2，explore_feed 的 snap_26。对照 WMF Framework/ExploreCardCollectionViewCell.swift、Wikipedia/Code/ArticleFullWidthImageCollectionViewCell.swift 和 Wikipedia/Code/WMFDailyGameExploreCell.swift，确认四个未展示的分支节点属于三种项目 Cell。只有 @25406 有标识，@25389、@25427、@25444 均无标识。相同的分支判断也命中系统导航栏内部容器。仅凭分叉数量会混入框架结构。

早期方案尝试用具体组件类型识别业务分组，无法覆盖自定义布局，已放弃。对 UIStackView 记录 [arrangedSubviews](https://developer.apple.com/documentation/uikit/uistackview/arrangedsubviews) 的成员关系与顺序，普通子视图可能包含额外装饰。页面根、宿主和已有语义优先保留。现有 className 不能对任意子类完成上述类型判断。

### SwiftUI

[解析入口](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L195-L223) 已读取限定类型名并判断自定义 View 候选，但[组装节点](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L885-L899)时 className 使用短名，simpleName 还可能改为按钮展示名。本机 iPhoneSimulator 26.5 SDK 的 SwiftUICore.swiftinterface 中，_ViewDebug.Properties 提供 type、value、position、size、transform 等，未列出每个实例的源码创建位置。限定类型只能用于识别类型归属，应用声明的标准 Stack 仍属于框架类型。

[iOS 26.5 报告](../../e2e/mobileuse-ios-26.5-review.html#overlay) overlay 对照 [Overlap 源码](../../e2e/ios/Sources/Host/Interactions.swift#L32-L46)。源码声明 VStack @19 和 ZStack @21，分支出现在它们的直接子节点 Tree @20、@22。两个按钮还引入 VStack @33、@83 和 HStack @60、@110。按类名会补入六个 Stack，按紧邻 Tree 的有效分支归回 Stack 则恢复两个。按钮 @23 和 @74 的 className 都是 AccessibilityAttachmentModifier，simpleName 是 Button。

候选规则为只跨过无独立信息的结构记录，遇到动作、手势、标识、独立状态、宿主或页面边界就停止。在目标路径上保留能解释多条分支的最近布局节点。若结构不匹配，保留完整树供展开。实验只验证了 Stack 与直接相邻 Tree 这一种形态。IceCubes 的 18 个候选缺少逐项源码对照。另有 14 个未展示 SwiftUI 节点在有效路径上带 ext.gesture，手势归属应单独验证，不宜按空动作表删除。

## 重复分组离线实验

2026-12-15，`main`，提交 `3414463`。本轮验证[单次快照压缩设计](../architecture/tree-compression.md)中的分组恢复规则。与前面的语法实验分开计量。样本为六份设备报告中的 171 份状态、Signal 20 份、Wikipedia 4 份和 IceCubes 2 份。原始 YAML 由同一份 JSON 重放核对，各候选统一使用紧凑格式，按 `o200k_base` 逐份编码求和。

| 条件 | 新增展示节点 | 估算 token |
|---|---:|---:|
| 原始 YAML | 0 | 78,387 |
| 紧凑格式，沿用原分组 | 0 | 59,441 |
| 所有有效分叉 | 737 | 65,816 |
| 只比较重复结构 | 58 | 59,836 |
| 只比较空间分离 | 141 | 60,686 |
| 同一对节点同时满足结构与空间条件 | 50 | 59,779 |
| 再比较分叉点类型 | 42 | 59,731 |
| 改为比较同范围包装链的代表类型 | 38 | 59,725 |

最后一组相对紧凑基线增加 284 token（0.48%），相对原始 YAML 减少 23.8%。12 份快照补回分组。逐份移除新增层并提升子节点后，3,640 个原展示节点的引用、顺序、父子关系和遮挡折叠标记一致。除 folded 外的各类计数总量一致。该结果不包含历史字段缺失的修复成本。

- Wikipedia 的 explore_feed 恢复外层卡片 @25389 和 @25427。底栏 @25732 和 @25756 的范围重合，只按重复结构会同时保留。两个内层 Cell 在各自父级下均无匹配，继续折叠。
- Signal 的 C-bottom 恢复表情容器 @269742 和 @269738。J-a 的工具栏、回到底部和输入区彼此分离，但内容结构不同，未新增分组。
- [SwiftUI layers 源码](../../e2e/ios/Sources/Host/Interactions.swift#L51-L72)中有三组双按钮叠放。iOS 16.0 和 26.5 均恢复这三组 ZStack。单组 overlay 没有同级匹配，仍可按原始路径查看。

这些反例修正了前文按组件类型直接决定去留的初步建议。平台类型信息仍可辅助定位，分组匹配只使用当前树中的相对关系和字段相等性。

## 正式实现回归

同一批 197 份快照通过 [buildDisplayTree](../../packages/mused/src/tree-compression.ts#L264) 回放后，原有 3,640 个展示节点全部保留。新增 38 个重复分组、162 个有独立手势的节点和 2 个仅凭勾选状态保留的节点。其中 126 个手势为 `unknown`，采集器确认存在手势但未解析出具体类型，不能据此推断可点击。

使用 `o200k_base` 逐份计算同一版输出，`--format yaml` 为 80,726 token，默认紧凑文本为 61,279 token，减少 24.1%。本轮包含手势和状态修复。上一节的 23.8% 源自原型与旧基线的对照。
