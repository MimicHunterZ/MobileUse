# 快照展示压缩调研

2026-12-15，MobileUse `main`，提交 `3414463`。本文保留历史实验、反例和未采用的方案。实现规则与验收条件统一见[单次快照压缩](../architecture/tree-compression.md)。早期的编号简写、文本合并、按具体组件类型决定去留等设想未采用。

## 信息缺失

[Android 报告](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#A20) A20 的 `snap_20` 中，默认输出是：

```yaml
- ChartBar @347 [click]: "一季度"
- ChartBar @348 [click]: "二季度"
```

同份完整 JSON 还有 `value="40/100"` 和 `value="85/100"`。在 2,251 个展示节点中，5 个节点同时具有不同的非空 text 和 value，另三个来自 CheckBox 和 Switch。建议 text 与 value 不同时显式保留两者，避免按字符串推断状态。新视图示意如下。

```text
ChartBar@347 click value="40/100": "一季度"
ChartBar@348 click value="85/100": "二季度"
```

[展示实现](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/packages/mobileuse-daemon/src/tree-service.ts#L97)按 text、value 顺序只取首个非空字段，并对长文本取前 160 个码点、标出原长度。滚动属性参与节点保留，[元数据输出](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/packages/mobileuse-daemon/src/tree-service.ts#L355)未单列 scrollable。本轮实验基线中，单独的 selected、checked、focused、testId 或 ext.gesture 也不构成独立保留条件。应逐项核对这些信息在归约前后是否仍能定位。下文的可逆性以当时的 YAML 为基准，完整数据以 [snapshotPath](../../.agents/skills/mobileuse/references/tree.md) 为准。

## 与 Codex Computer Use 对照

在 iPhone 17 Pro 模拟器 iOS 26.5 的 Ice Cubes `#video` 页面，通过电脑插件读取 Simulator 原生窗口。以下为去除账户信息后的格式示例。

```text
7 pop up button Secondary Actions: Cancel, …, 回复, 转嘟, 喜欢, 分享嘟文链接, status.action.context-menu
11 pop up button Description: #video, Secondary Actions: Cancel
12 button Description: 添加账户, ID: person.badge.plus, Secondary Actions: Cancel
```

首次读取包含窗口、菜单、焦点及工具栏。应用区域按编号、角色、名称和额外动作组织，帖子正文未显示，多行重复 Cancel。第二次读取报告 Removed element IDs: 6-10，并以 + 标记新增节点，编号从 31 开始。插件返回的接口说明允许用 disableDiffing 请求全树。这里只观察了 macOS 窗口 AX 输出，无法推定内部筛选算法。

MobileUse 本地缓存同一页面的 snap_41 重放后有 86 行，包含页面根、跨框架宿主和正文等内容。两次采集时间不同，只对照结构。可借鉴单行展示和后续差量读取。`3414463` 沿用 [ADR 0001](../adr/0001-current-snapshot.md) 的规则，刷新后旧引用失效。当时建议先评估单次输出，跨快照比较另行匹配节点，匹配有歧义时返回完整视图。现行 [ADR 0017](../adr/0017-session-node-references.md) 规定同一会话内为同一控件保留引用，操作后用完整树比较变化。

## 离线对照

读取六份设备报告内嵌的 `cases[].states`，每个状态使用同一份 full 和 yaml。将 full.tree 作为 roots、沿用原 snapshotId 与报告路径，通过 [serializeTreeYaml](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/packages/mobileuse-daemon/src/tree-service.ts#L473) 重放，去除首尾空白后 171 份均一致。按 Unicode 码点计字符，使用 js-tiktoken 1.0.21 的 o200k_base 对每份输出单独编码后求和。报告使用文件名代替绝对路径。样本中有跨版本重复场景，数字用于比较格式。

| 报告 | 状态数 | YAML token | 紧凑文本 token |
|---|---:|---:|---:|
| [Android](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html) | 54 | 11,818 | 11,298 |
| [Flutter Android](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html) | 25 | 6,294 | 5,641 |
| [Flutter iOS 16](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-ios-16.0-review.html) | 26 | 7,676 | 6,937 |
| [Flutter iOS 26.5](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-ios-26.5-review.html) | 26 | 7,688 | 6,953 |
| [iOS 16](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-ios-16.0-review.html) | 20 | 5,739 | 5,193 |
| [iOS 26.5](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-ios-26.5-review.html) | 20 | 5,754 | 5,238 |
| 合计 | 171 | 44,969 | 41,260 |

实验从原 YAML 逐行转换。用每层一个制表符替代列表缩进和短横线。对类名仅含 ASCII 字母、数字、下划线、点或美元符，且元数据无双引号和内部右方括号的标准节点行，将类名与 @ref 相连、移除元数据外括号，末项为 +N folded 时移至引用后写作 +N。复杂行保留原字段写法。以下两行来自 [Flutter 表单](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html#form)。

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
| Android View | 普通 View 优先读取原生文本和描述，以无障碍字段补缺，省略与文本相同的标签。虚拟子节点也可独立进入树。[ViewProvider.kt 第 123–170 行](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewProvider.kt#L123-L170) | 跨节点按字符串去重会丢失同名控件或虚拟节点的定位信息。 |
| Compose | 从未合并语义根递归读取已放置节点，逐个输出动作、状态和 testTag，未输出 `mergeDescendants` 标志。[ComposeProvider.kt 第 40、92–101、176–200 行](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeProvider.kt#L40) | 仅凭快照无法准确还原开发者指定的合并范围。可用 [A21 示例第 504–509 行](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoCases.kt#L504-L509) 验证聚合后仍能按 `a21-merged-child` 找到子文本。 |
| UIKit | 按钮已有标题时省略其标题标签的重复文本。祖先已作为可点击的无障碍元素时，非独立无障碍子节点仅凭按钮或链接特征不会重复声明点击，独立控件事件和单击手势仍生效。[UIKitControl.swift 第 44–61、78–96 行](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/ios/Sources/MobileUseUIKit/UIKitControl.swift#L44-L96) | 按祖先可点击统一吞并后代，会隐藏独立操作。 |
| SwiftUI | 按钮动作优先归到带标识的节点，其次归到有布局的节点。独立手势写入绑定节点的 `ext.gesture`，非按钮的 `actions` 为空。[SwiftUIProvider.swift 第 653–669 行](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L653-L669)、[第 872–899 行](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L872-L899) | 按空动作表折叠可能掩盖手势及命中路径。将子文本作为按钮摘要时，应保留按钮的动作、边界与引用，并保留文本来源。 |

## 开发者布局和框架内部布局的识别

2026-12-15，在同一提交上离线重放。建议将“实现类在哪里定义”“实例由哪段代码创建”“是否值得展示”分别判断。类名、资源名和注册标识可以定位对象。没有创建证据时，将来源保留为未知。以下规则只用于评估，未改变默认树和协议。

### 复现实验

本机同级 `test_learn` 下使用 Signal-Android 的 `benchmark/signal-perf-29/{validation/live,live}`、wikipedia-ios 与 IceCubesApp 的 `mobileuse-ios-review.html`。另取本仓库 Android、iOS 16.0 与 26.5、Flutter iOS 26.5 验收报告，共 146 份。将每份完整 JSON 的 tree 作为 roots，用报告内的路径和编号重放 [serializeTreeYaml](../../packages/mobileuse-daemon/src/tree/tree-service.ts#L171)，忽略首尾空白后均与存档一致。

按 [buildDisplayTree](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/packages/mobileuse-daemon/src/tree-service.ts#L302) 得到展示节点集合，再加入其显式引用的遮挡者 byId。从完整树后序遍历，若子树包含集合成员则记为一条有效分支。以下只统计当前未展示节点，数量按快照内节点累计。手势、状态等本已被遗漏的节点须先单独校验，本实验用于比较候选范围，不是分类准确率。

| 样本 | 全树中未展示的候选 | 位于有效路径 | 进一步筛选 |
|---|---:|---:|---|
| Signal 20 份，Android View 有 testId | 5,027 | 539 | 147 个至少有两条有效分支，其中 130 个类名以 org.thoughtcrime. 开头 |
| Wikipedia 4 份，UIKit 有 testId | 4 | 1 | 有 13 个未带 testId 的 UIKit 分支点，按标识会漏掉这些分组 |
| IceCubes 2 份，SwiftUI 的 HStack、VStack、ZStack、LazyHStack、LazyVStack | 1,394 | 84 | 直接检查 Stack 的分支数得到 0，计入紧邻的 Tree 分支后得到 18 个候选 |

有效路径以外也包含隐藏、视口外及已整层折叠的分支。默认展示沿用既有可见性规则。查找指定节点时，可用原始树重新取路径，不依赖该节点已在默认树出现。

### Android View

布局声明位置、控件实现类和默认展示价值需要分别判断。基线中的 [ViewProvider](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewProvider.kt#L296-L304) 用 View ID 的资源条目名填充 `testId`，没有记录布局来源。[mobileuse-daemon](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/packages/mobileuse-daemon/src/tree-service.ts#L133) 对可见节点保留页面根、跨框架边界、有效内容和交互等信息，单独的 `testId` 不触发保留。

- [API 29](https://developer.android.com/sdk/api_diff/29/changes/android.view.View) 起可读取 [View.getSourceLayoutResId()](https://developer.android.com/reference/android/view/View#getSourceLayoutResId())。AOSP [View 构造函数](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-10.0.0_r1/core/java/android/view/View.java#L5200-L5215) 在调试属性开关外记录来源。[ResourcesImpl](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-10.0.0_r1/core/java/android/content/res/ResourcesImpl.java#L1305-L1310) 对空属性集和非系统 XML 解析器返回 `ID_NULL`（0）。API 26–28 或返回 0 时，来源记为未知。系统本身也使用 [XML 布局](https://github.com/aosp-mirror/platform_frameworks_base/blob/android-15.0.0_r1/core/res/res/layout/screen_simple.xml#L24-L42)，[应用与依赖库会合并资源](https://developer.android.com/studio/projects/android-library#Considerations)，区分宿主与依赖 XML 还需该构建变体的资源来源记录。
- [B05](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/android/demo-app/src/debug/kotlin/io/github/mimichunterz/mobileuse/demo/debug/DemoCases.kt#L249-L255) 直接用 Kotlin 创建六层 `FrameLayout`。Signal v8.39.2 的 [chatHost](https://github.com/signalapp/Signal-Android/blob/a012ce59ad3838d4fa90c0e899cf4c59774abb6f/app/src/main/java/org/thoughtcrime/securesms/conversation/v2/ConversationFragment.kt#L1042-L1051) 同样由代码创建，承担 Fragment 根和层叠布局。两例都没有 XML 来源，[现有测试](../../packages/mobileuse-daemon/src/tree/tree-service.test.ts#L85-L108)要求折叠六层包装，页面根则要保留。
- Signal 本机历史样本 `benchmark/signal-perf-29/validation/live/A-bottom.{json,yaml}`（`snap_777`）中，Decor 下 AppCompat 外层的 `@271081` 与页面根 `@271093` 都是全屏、无 testId、无动作的 `android.widget.FrameLayout`，后者由 `pages[].children[].rootId` 标识。同一快照中，9 个[发出消息的 FrameLayout](https://github.com/signalapp/Signal-Android/blob/a012ce59ad3838d4fa90c0e899cf4c59774abb6f/app/src/main/res/layout/v2_conversation_item_text_only_outgoing.xml#L34-L69) 和 8 个[收到消息的自定义 ShrinkWrapLinearLayout](https://github.com/signalapp/Signal-Android/blob/a012ce59ad3838d4fa90c0e899cf4c59774abb6f/app/src/main/res/layout/v2_conversation_item_text_only_incoming.xml#L90-L106) 均由应用 XML 声明，带 `conversation_item_body_wrapper`，默认 YAML 未显示这些容器。例如 `@271418` 折叠后保留正文 `@271419`。历史样本未采集布局来源 ID，来源判断依据源码和层级对照。

建议遵循 [ADR 0003](../adr/0003-preserve-ui-node-structure.md) 保留完整结构。若需验证开发者声明的位置，可在 Debug 构建中核对 XML 合并来源，对代码创建的 View 另行记录创建位置。布局来源只辅助定位，默认折叠仍按页面边界与节点语义判断。

### UIKit

[UIKitSnapshot](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift#L344-L393) 采集 subviews 及标识，标识还可能来自 SwiftUI 挂载。通过 [Bundle(for:)](https://developer.apple.com/documentation/foundation/bundle/init(for:)) 可定位类所属的映像资源包。项目用普通 UIView 搭布局时，实例仍具有 UIKit 的类型，如 [Controls.swift 中的 wrapper](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/e2e/ios/Sources/Host/Controls.swift#L106-L115)。Apple 对 [subviews](https://developer.apple.com/documentation/uikit/uiview/subviews) 特别说明系统复合控件的内部结构可能变化。

Wikipedia 本机源码 0ef95c2，explore_feed 的 snap_26。对照 WMF Framework/ExploreCardCollectionViewCell.swift、Wikipedia/Code/ArticleFullWidthImageCollectionViewCell.swift 和 Wikipedia/Code/WMFDailyGameExploreCell.swift，确认四个未展示的分支节点属于三种项目 Cell。只有 @25406 有标识，@25389、@25427、@25444 均无标识。相同的分支判断也命中系统导航栏内部容器。仅凭分叉数量会混入框架结构。

早期方案尝试用具体组件类型识别业务分组，无法覆盖自定义布局，已放弃。对 UIStackView 记录 [arrangedSubviews](https://developer.apple.com/documentation/uikit/uistackview/arrangedsubviews) 的成员关系与顺序，普通子视图可能包含额外装饰。页面根、宿主和已有语义优先保留。现有 className 不能对任意子类完成上述类型判断。

### SwiftUI

[解析入口](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L196-L223) 已读取限定类型名并判断自定义 View 候选，但[组装节点](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift#L885-L899)时 className 使用短名，simpleName 还可能改为按钮展示名。本机 iPhoneSimulator 26.5 SDK 的 SwiftUICore.swiftinterface 中，_ViewDebug.Properties 提供 type、value、position、size、transform 等，未列出每个实例的源码创建位置。限定类型只能用于识别类型归属，应用声明的标准 Stack 仍属于框架类型。

[iOS 26.5 报告](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-ios-26.5-review.html#overlay) overlay 对照 [Overlap 源码](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/e2e/ios/Sources/Host/Interactions.swift#L32-L46)。源码声明 VStack @19 和 ZStack @21，分支出现在它们的直接子节点 Tree @20、@22。两个按钮还引入 VStack @33、@83 和 HStack @60、@110。按类名会补入六个 Stack，按紧邻 Tree 的有效分支归回 Stack 则恢复两个。按钮 @23 和 @74 的 className 都是 AccessibilityAttachmentModifier，simpleName 是 Button。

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
- [SwiftUI layers 源码](https://github.com/MimicHunterZ/MobileUse/blob/34144639843d44b7ab5782b9ff5a290df78592fd/e2e/ios/Sources/Host/Interactions.swift#L48-L72)中有三组双按钮叠放。iOS 16.0 和 26.5 均恢复这三组 ZStack。单组 overlay 没有同级匹配，仍可按原始路径查看。

这些反例修正了前文按组件类型直接决定去留的初步建议。平台类型信息仍可辅助定位，分组匹配只使用当前树中的相对关系和字段相等性。

## 正式实现回归

同一批 197 份快照通过 `dbe0fe6` 的 [buildDisplayTree](https://github.com/MimicHunterZ/MobileUse/blob/dbe0fe62b3f8749018c898a3ef465a4538ce9051/packages/mobileuse-daemon/src/tree-compression.ts#L264) 回放后，原有 3,640 个展示节点全部保留。新增 38 个重复分组、162 个有独立手势的节点和 2 个仅凭勾选状态保留的节点。其中 126 个手势为 `unknown`，采集器确认存在手势但未解析出具体类型，不能据此推断可点击。

使用 `o200k_base` 逐份计算同一版输出，`--format yaml` 为 80,726 token，默认紧凑文本为 61,279 token，减少 24.1%。本轮包含手势和状态修复。上一节的 23.8% 源自原型与旧基线的对照。

## 手势识别与页面归属的展示边界

2026-12-16，MobileUse `b546f38`。本节为设备实验前的源码核对与候选方案。范围为 Android View、Compose、UIKit 和 SwiftUI 的触屏输入，沿用[宿主零业务改动](../adr/0004-build-only-integration.md)与[能力识别原则](../adr/0006-control-capabilities.md)。后续结果见[运行验证](#手势与页面摘要的运行验证)。

### 为什么单独存放 pages

[最初的页面归属设计](https://github.com/MimicHunterZ/MobileUse/blob/5531d14b3cf8c24def3313fccfe70af125a33f81/docs/commands/tree.md#L197-L201)将控制器和视图分开编号。控制器没有独立的屏幕矩形、裁剪范围和遮挡关系。控制器引用标识对象，`rootId` 指向同一份快照中的视图，便于按页面展开。最初也考虑过用控制器引用检查对象和定位源码。`b546f38` 的 [tree 查询](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/packages/mobileuse-daemon/src/tree-service.ts#L39)按页面根展开 UI 子树。

[Android](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/PageCollector.kt)递归收集 Activity 和已添加、未隐藏的 AndroidX Fragment，Fragment 根需挂载且可见。两端均保留有有效子页但自身没有根锚点的容器。[iOS](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift#L243)分别取当前 Tab、导航栈顶、普通子控制器，并追加直接呈现的模态页。页面父子关系和 View 包含关系可不同。

从同级 `test_learn/{IceCubesApp,wikipedia-ios}/mobileuse-ios-review.html` 的 `#data` 读取 `cases[].states[].full`，按页面 `rootId` 在 `tree` 中索引子树。以下计数包含根节点，动作统计按 `actions` 非空节点计数。

| 快照 | 核对结果 | 对展示的影响 |
|---|---|---|
| Wikipedia 引导首屏 | 应用根 View 子树有 18 个节点，引导页子树有 273 个，交集为空。第二步引导页的 447 个节点也全部在外部 | 按控制器父子关系插入 UI 树会改变真实归属。模态入口需独立保留 |
| Wikipedia 探索首页 | 12 个控制器中 7 个为卡片，5 个根标为 hidden，另外 2 个根未标隐藏。业务源码 ExploreViewController.swift 第 709–717 行对每张卡片调用 addChild | 默认页面摘要应区分隐藏项。卡片内容在 UI 树中保留，重复的页面入口可分组 |
| IceCubes 视频流初始及滚动后 | 5 个根的矩形均为 1206 × 2622，依次覆盖 175、175、171、171、170 个有动作的节点，含隐藏与视口外项。首屏 Tab 和导航容器分别额外覆盖 2 个 Tab 按钮和 1 个按钮，三者均未标记 visibility | 相同矩形不能用于判定子树等价。只保留最内层入口会缩小按页展开的范围 |

当时的[压缩逻辑](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/packages/mobileuse-daemon/src/tree-compression.ts#L75)将页面根作为锚点，[文本](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/packages/mobileuse-daemon/src/tree-text.ts#L149)直接遍历原始页面。建议保留完整归属关系与原引用，默认摘要突出当前内容、模态和独立分支。框架容器可合并显示，需保留访问外层操作的入口。隐藏根若仍有独立展示的子页，应单独检查子页。禁止仅依赖类名、面积或固定深度判定是否为业务页面。

### 触屏输入与动作的对应关系

现有[动作协议](../../protocol/schema/ui.ts#L10)表达节点能力。手势还包含触点数、方向、时间和竞争条件。建议只有能定位操作对象且有足够证据时才增加动作。无法解析的原始绑定保留在完整快照，避免默认输出重复的 `unknown`。SDK 识别出的声明、动作接口和一次输入实际触发的回调应分别验证。

#### Android

[View 采集器](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/A11ySupport.kt#L150-L166)与 [Compose 采集器](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/sdk/android/mobileuse-compose/src/main/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeProvider.kt#L76)已有点击、长按、滚动与输入。另核对 Android SDK 37 源码和 Google Maven 的 [UI 1.7.8](https://dl.google.com/dl/android/maven2/androidx/compose/ui/ui/1.7.8/ui-1.7.8-sources.jar)、[Foundation 1.7.8](https://dl.google.com/dl/android/maven2/androidx/compose/foundation/foundation/1.7.8/foundation-1.7.8-sources.jar)、[UI 1.12.1](https://dl.google.com/dl/android/maven2/androidx/compose/ui/ui/1.12.1/ui-1.12.1-sources.jar)、[Foundation 1.12.1](https://dl.google.com/dl/android/maven2/androidx/compose/foundation/foundation/1.12.1/foundation-1.12.1-sources.jar)。

| 证据 | 可识别范围 | 主要歧义 |
|---|---|---|
| [Android 无障碍动作](https://developer.android.com/reference/android/view/accessibility/AccessibilityNodeInfo.AccessibilityAction)与 Compose SemanticsProperties.kt | 滚动、翻页、设置进度、展开、收起、关闭、自定义动作等按实际声明读取 | 设置进度可由多种输入完成，关闭也未指定滑动方向。Android API 32 起的拖放开始、放下、取消属于拖放会话，各阶段的可用动作不同 |
| [GestureDetector](https://developer.android.com/reference/android/view/GestureDetector)、[ScaleGestureDetector](https://developer.android.com/reference/android/view/ScaleGestureDetector) | 应用主动向识别器传递事件，可识别双击、长按、滚动、快速滑动或缩放 | View 没有统一的识别器注册表。仅知道触摸监听器存在无法确定回调及其业务条件 |
| Compose Clickable.kt | 两版 SemanticsActions 都没有标准双击。CombinedClickableElement 的检查属性均有 enabled 与 onDoubleClick，非空回调可作为双击声明证据 | 指针处理代码与标准修饰符的覆盖范围不同。需验证回调更新、禁用状态和同一布局多个修饰符的归属 |
| Draggable.kt、Draggable2D.kt、AnchoredDraggable.kt、Scrollable.kt | 可区分单轴拖动、二维拖动、锚点拖动和滚动，按实际提供的属性读取轴向、反向、启用状态 | 拖动不能直接推导为排序、侧滑删除或长按启动 |
| Transformable.kt、DragAndDropSource.kt、DragAndDropTarget.kt | 可发现变换处理、拖放源与目标声明 | 回调可忽略缩放或旋转，目标还需判断传入数据，触发方式随版本和实现变化 |
| [pointerInput](https://developer.android.com/develop/ui/compose/touch-input/pointer-input/understand-gestures) 与 SuspendingPointerInputFilter.kt | 检查属性提供键与处理函数 | 自定义双击、长按拖动、多指变换和事件消费逻辑在函数体中。处理函数字段从 pointerInputHandler 变为 pointerInputEventHandler |

候选读取路径为 SemanticsNode.layoutInfo → LayoutInfo.getModifierInfo() → ModifierInfo.modifier → InspectableValue。两版 ModifierNodeElement.kt 均按需计算 inspectableProperties，另有 debugInspectorInfo 包装受全局开关控制。仅沿语义节点遍历会漏掉独立的无语义布局。检查属性属于调试信息，需按版本验证，避免调用业务回调或遍历任意业务对象。

真实反例见同级 Signal-Android `a08d08b` 的 V2ConversationItemTextOnlyViewHolder.kt 第 122–133、155–156 行。正文和根 View 将事件交给同一识别器，只有未多选时双击才触发消息操作。仅按两个监听器生成两个双击动作会重复，进入多选后还会误报。

[Compose 语义动作](https://developer.android.com/reference/kotlin/androidx/compose/ui/semantics/SemanticsActions)还需区分只有标签、回调存在和禁用状态。自定义语义操作可替代滑动删除等触摸操作，标签不能提供具体的手指轨迹。构建期追踪注册参数和回调可作为单独实验，需解决节点归属、条件分支和版本成本。只记录输入轨迹无法说明业务回调是否消费事件。

#### iOS

[UIKit 采集器](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/sdk/ios/Sources/MobileUseUIKit/UIKitControl.swift#L54)已将符合条件的单指单击、长按映射到动作。对照 [UIKit 标准识别器](https://developer.apple.com/documentation/uikit/handling-uikit-gestures)与 iPhoneSimulator 26.5 SDK 的 UI*GestureRecognizer.h，点击可读次数和指数量，长按可读前置点击、时长和容许位移，滑动可读方向，平移可读触点范围，边缘平移可读边缘，还能识别捏合、旋转。应先区分滚动视图自身平移、导航返回与独立内容操作。识别器的 delegate、触摸类型和运行时竞争会改变响应，平移没有直接给出业务拖动目标。

[SwiftUI 手势解析](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/sdk/ios/Sources/MobileUseUIKit/SwiftUIInteractions.swift#L150-L165)已识别点击次数、长按、拖动和[顺序、互斥、同时组合](https://developer.apple.com/documentation/swiftui/composing-swiftui-gestures)。长按再拖动要保留前置条件，互斥分支需保留优先关系，同时组合需区分组合内部和父子视图上的同时识别。[空间点击、放大和旋转](https://developer.apple.com/documentation/swiftui/gestures/)有公开类型，SDK 能否从各版本调试树解包需实测。自定义或类型擦除的包装只沿现有反射路径读取，失败时快照未携带真实包装类型。

两版 iOS 报告分别遍历全部 20 份快照的 `ext.gesture.tree.kind`，每版 64 个绑定，55 个 unknown，其中 50 个位于已标注 `actionSource=gesture+action` 的按钮子树内。祖先关系不能单独证明手势冗余。[独立输入验收](ios-validation.md#路径和手势验收)中 iOS 16.0 和 26.5 的手势预测分别符合 11/13 和 12/13。子视图纵拖时前者只滚动父列表，后者只触发子视图回调。声明不足以预测实际接收者。

### 源码调研提出的验证项

1. 同一外观分别使用双击回调开关、禁用态、仅 pointerInput、无语义叶子和同一处理器挂载多处。对照两版 Compose 运行时能读取的属性、节点归属和读取成本。自定义业务条件按本轮范围排除。
2. 区分滚动、拖动、长按拖动、系统拖放会话和仅消费平移的变换回调。iOS 增加标准识别器与 SwiftUI 包装对照。逐项记录采集声明、真实输入和实际触发的回调，检查误报与漏报。
3. 页面摘要对照引导页、Tab 切换、导航按钮、分栏、隐藏卡片和弹窗，核对每个保留引用展开的节点集合及原有操作入口。沿用[页面验收](../../e2e/ios/pages.e2e.ts)的快照一致性检查。

## 手势与页面摘要的运行验证

2026-12-16，基线 `b546f38`。本轮使用隔离的 Debug 宿主、现有 CLI、模拟器和存档快照。排除自定义 `pointerInput` 函数体及任意业务回调的自动分析。各项计时采用不同输入和计量单位，主机有并发构建，只用于评估单项读取成本。

### 页面引用回放

从本仓库 6 份验收 HTML 读取 171 份完整快照，另取 Wikipedia 4 份、IceCubes 2 份和 Signal 20 份。将 `tree` 作为 `roots` 传入 [buildDisplayTree](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/packages/mobileuse-daemon/src/tree-compression.ts#L211)，用 [subtree](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/packages/mobileuse-daemon/src/tree-service.ts#L39) 逐个检查 335 个页面引用均指向原根。比较两种页面摘要时，只改变展示入口，保留原始归属树。

- 只显示末级页面时，原本能从至少一个页面进入的已展示动作节点有 44 个不再被任何摘要入口覆盖。其中 Wikipedia 首页 19 个、文章页 11 个，IceCubes 两份各 5 个，两版原生 iOS 报告各 2 个。全局 UI 树仍可查到这些节点。
- 对照方案标记已展示节点中具有动作、文字、值、标签、提示、测试标识、滚动、选中、焦点、勾选字段、手势或 blocked 的节点。隐藏根没有标记内容时提升其子页。仅当原始与归约后均只有一个子页、两根都展示、子根位于父根子树内且标记集合相同时，折叠父入口。重新以摘要锚点压缩，校验原标记节点、动作引用顺序、按页可达的标记集合及保留引用的根对象。

| 样本 | 原页面数 | 对照方案入口数 | 末级方案遗漏的动作节点 |
|---|---:|---:|---:|
| Android 与 Flutter Android | 79 | 79 | 0 |
| Signal | 44 | 28 | 0 |
| Flutter iOS 两版 | 122 | 78 | 0 |
| 原生 iOS 两版 | 61 | 51 | 4 |
| Wikipedia | 19 | 13 | 30 |
| IceCubes | 10 | 6 | 10 |
| 合计 | 335 | 255 | 44 |

对照方案中 5 个隐藏根被省略、75 个容器入口被折叠。1,336 个已展示动作节点引用和顺序相同，59 个原展示节点随根锚点变化被折叠。Wikipedia 首页从 12 项降到 7 项，两个可见卡片入口仍保留。IceCubes 每份从 5 项降到 3 项。**该规则仍会折叠业务对象名称**，例如 Signal 的 Activity 与 Fragment 覆盖相同内容时丢失 Activity 名称。建议保留业务名称与引用，优先压缩已确认的框架宿主，分开评估页面摘要与 UI 树锚点是否需要联动。

另用深度优先遍历记录各根的子树区间和标记数。子树具有包含关系时，标记数相同即可判定集合相同。与直接比较集合的方案逐份核对，保留的页面编号序列相同。Node.js 对每份已展开的展示列表预热 1 次、计时 10 次，包含标记与区间计算，排除解析、原树压缩和输出。195 份不足千节点的样本耗时 P50/P95 为 0.009/0.032 ms，两份万节点以上的 IceCubes 为 0.666/0.843 ms。

### iPad 页面实验

iPad Pro 13 英寸 M5，iPadOS 26.5。先构建 CLI，再执行 [pages.e2e.ts](../../e2e/ios/pages.e2e.ts)。首次在切换同级窗口后遇到 STALE_REF，常规流程复跑通过，含五份成功快照、导航页引用、模态弹窗、Tab 切换、全部窗口隐藏时的 APP_NOT_FOREGROUND 及恢复。额外设置 MOBILEUSE_IOS_MULTISCENE=1 时，最后一步实际返回新场景快照。模拟器 backboardd 日志显示原场景在 12:22:21.835 转为 inactive，新场景在 12:22:21.960 转为 foreground，未形成两个同时活跃的场景。随后在 iPad Pro 11 英寸第三代、iPadOS 16.0 上执行同一双场景测试，首次出现 STALE_REF，重跑通过，最终返回 AMBIGUOUS，消息中含两个前台场景编号。另 5 份 iPadOS 16.0 快照的 26 个引用均正确，保留 28 个已展示动作节点，末级方案漏掉 27 个按页入口对应的动作节点。

独立 UISplitViewController 双栏宿主分别放置 master 与 detail 按钮。第一次详情按钮位于主栏后方，采集标为 blocked。第二次将详情按钮移到外露区域，两个按钮均有 click 且未标遮挡。上述五份常规快照加两份双栏快照共 36 个页面，全部引用指向原根，对照方案保留两个分支、弹窗和切换后的页面，66 个已展示动作节点均保留。只留末级会有 41 个动作节点失去按页入口。

### UIKit 识别器与输入

iPhone 17 Pro Max，iOS 26.5，Xcode 26.6。独立 UIKit 应用记录 began、ended 和控件回调，由 XCUITest 输入。单击后间隔 1 秒再双击，双击区只有一次 ended。横拖 100 pt 触发平移，向上拖动列表 80 pt 后结束拖动时偏移为 70 pt。长按区依次执行 0.06 秒后拖动、0.8 秒静止、0.8 秒后拖动，后两次分别收到起止坐标 50→50、50→150，只有一个长按识别器。请求缩放 1.8 倍、旋转 1 rad，回调分别为 1.786 和 1.016 rad。长按 1 秒后横拖 250 pt 触发系统拖放会话，点击开关收到 valueChanged，左边缘右拖离开当前页面。

- 同一个导航容器有两个直接触摸平移识别器，可分别按[边缘返回](https://developer.apple.com/documentation/uikit/uinavigationcontroller/interactivepopgesturerecognizer)和[内容区返回](https://developer.apple.com/documentation/uikit/uinavigationcontroller/interactivecontentpopgesturerecognizer)比对对象身份，后者仅检查声明。滚动可核对 [panGestureRecognizer](https://developer.apple.com/documentation/uikit/uiscrollview/pangesturerecognizer)。
- 滚动视图自带一个平移和两个长按，开关内部有一个平移和一个长按，列表单元格内容有一个长按。仅安装 UIDragInteraction 的普通视图出现一个点击和两个长按识别器。按类型直接输出动作会重复或误报。
- 预先展开 63 个视图的 66 个识别器，主线程读取启用、触摸类型、参数、部分归属并计算校验值，51 批各 100 次，单次全扫批均值 P50/P95 为 48.72/71.18 µs，不含遍历建表、序列化和回调。

### Android View 与 Compose 输入

Android 37 模拟器，1080 × 2400，420 dpi，AGP 9.1.1、Gradle 9.3.1、Compose 编译插件 2.2.21。分别从两个 Debug APK 的 META-INF 验证 Foundation 与 UI 版本为 1.7.8 和 1.12.1。每版启动前分别关闭和开启 isDebugInspectorInfoEnabled，每次运行三个阶段，共 12 组。通过 DecorView.dispatchTouchEvent 投递单指和双指事件，核对状态增量及回调次数。

同一 Column 的六行分别放置 combinedClickable、反向水平 draggable、transformable、draggable2D、叠加两次的 combinedClickable 和纵向 scrollable。对照未合并语义树与从根布局通过内部 LayoutNode.getChildren 访问的布局树，逐项读取修饰符的 nameFallback 和 inspectableElements。

| 验证项 | 两版实测 |
|---|---|
| 节点覆盖 | 每组 8 个布局、4 个语义节点。后者只有根、首行、第五行和第六行。第 2–4 行真实输入均有响应，仅沿语义树读取修饰符会漏掉这三行 |
| 标准修饰符 | 调试开关两种状态下均可读五种手势修饰符的 enabled。禁用后声明仍存在，对应输入没有点击或状态增量 |
| 双击 | 首行启用且有双击回调、移除双击回调、恢复并禁用三阶段，onDoubleClick 分别为非空、空、非空，同位置两次轻点分别得到一次双击、两次单击、无回调 |
| 重复声明 | 第五行同时读到两份 combinedClickable，实际只有内层触发一次 |
| 移动与变换 | 水平右移记录负增量，斜向移动得到二维增量，双指同时改变间距和夹角得到缩放与旋转，纵移得到滚动增量。该样本的回调同时处理多种变换，其他应用可以只处理其中一部分 |

已取得 8 个布局引用并首次读取属性后，主线程预热 100 次，再对 500 次读取全部修饰符、名称和属性并计数的耗时排序。调试开关关、开两组 P50/P95 分别为 1.7.8 的 40.4/210.2、29.4/163.8 µs，1.12.1 的 50.1/367.5、41.0/195.9 µs。未计布局发现、反射访问子节点、首次生成属性及序列化。扩大覆盖面依赖内部布局接口，需独立评估版本兼容与大树成本。

View 另用 `adb shell input draganddrop 200 300 200 1000 1200` 执行真实拖放。源 TextView 长按启动 startDragAndDrop，目标依次收到 STARTED、ENTERED、DROP、ENDED。事件内检查无障碍动作，源始终有 LONG_CLICK，未出现 DRAG_START 或 DRAG_CANCEL。目标初始与 STARTED 时没有 DRAG_DROP，在 ENTERED、DROP、ENDED 回调内出现。默认 SeekBar 初始位置同时声明 SET_PROGRESS、SCROLL_FORWARD。该样本说明触摸拖放可在没有无障碍启动声明时成功，调值控件也可能提供前进操作。

另在 Compose 1.12.1 用同一 transformable 和状态接收两轮相同双指输入，四步内每步中心向右移动 17.5 px，同时改变间距和夹角。两轮 state、canPan 均非空，enabled 为真，lockRotationOnZoomPan 为假。首次关闭检查开关时主线程延迟，重跑核对逐步记录后，两个开关状态得到相同结果。

| 回调使用的分量 | 横向位移 | 缩放倍数 | 旋转角 |
|---|---:|---:|---:|
| 全部 | 70 px | 2.447529 | −11.309933° |
| 只用平移 | 70 px | 1 | 0° |

同页 SeekBar 初值 0，直接调用 setProgress(15) 后为 15，无障碍 ACTION_SET_PROGRESS(30f) 返回成功且值为 30，按下并水平拖至控件宽度的 75% 后为 79。调值和触摸都生效。对外可以共用一份动作列表，SDK 分别核对操作能力和触摸条件，避免由可设值推定拖动方式，或由变换处理器推定应用会应用全部变换。

### 折叠未解析手势的对照

在内存副本里移除 `tree.kind=unknown` 的手势扩展，保持其余字段不变，再运行原版压缩。原生 iOS E2E 两版各折叠 55 个修饰符，Wikipedia 折叠 4 个，IceCubes 原始 214 个绑定中仅 12 个在默认视图出现，折叠 12 个。四份报告共 46 份快照，动作、已识别手势和 blocked 节点的引用序列保持一致。真实应用存档没有运行时类型，不能由所在层级还原类型。

同一实验应用到新增的 10 份独立 SwiftUI 样本，每份仅有的一个手势绑定都会被折叠，且没有任何节点声明 actions。对原有报告只检查动作节点数量会漏掉这类回归。应先识别能读取的标准手势，保留未解析独立绑定的定位信息，再处理控件内部的重复信息。

### SwiftUI 运行时类型与独立输入

复制基线 SDK 和 iOS 验收工程，在 [gestureTree](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/sdk/ios/Sources/MobileUseUIKit/SwiftUIInteractions.swift#L150-L165) 的解包失败处记录动态类型、直接字段名和字段类型。用 iPhone 14 Pro、iPhone 17 Pro 模拟器分别重采 20 份原有快照，输入由未链接 SDK 的独立 Demo 接收。首轮跨命令查找遇到引用失效，后续触点取自同一份已保存的快照。iOS 16.0 首台模拟器的测试进程加载停滞，换到另一台同型号、同运行时的模拟器执行输入，沿用相同坐标。

两版各有 64 个顶层绑定，4 个 tap、3 个 exclusive、1 个 sequence、1 个 drag，余下 55 个全部为 SwiftUI.PhysicalButtonPressGesture。唯一直接字段是 allowedButtonTypes，缺少触屏点击次数和组合成员。每版 50 个位于按钮内，另外 5 个对应 [Review.swift](../../demos/ios/Sources/Host/Review.swift) 中的开关，分别为 mixed、transform 的“启用”，profile 的“允许通知”和 state 前后的“允许提交”。因此只按按钮祖先过滤会遗漏开关，也可能误删业务手势。对每个未解析绑定重复 100 次反射、类型名转换及字符串拼接，取每个绑定的平均值后求中位数，16.0 为 4.224 µs，26.5 为 2.003 µs，不含序列化。

另用独立视图分别安装下表中的标准手势，每个回调记录场景名。现有解析器对这些样本也返回 unknown。

| 额外样本 | 可读证据 | 识别边界 |
|---|---|---|
| SpatialTapGesture(count: 2) | count、coordinateSpace | 可区分单击和双击 |
| MagnificationGesture、MagnifyGesture | minimumScaleDelta | 可识别缩放声明，具体业务效果由回调决定 |
| RotationGesture、RotateGesture | minimumAngleDelta | 可识别旋转声明 |
| AnyGesture(TapGesture(count: 2)) | storage 的动态类型含 AnyGestureStorage&lt;TapGesture&gt; | 类型名未包含次数，直接字段无法区分单击和双击 |

旧版缩放与旋转类型在 16.0 另含内部 gesture 字段，在 26.5 未见此字段。优先读取公开手势参数，保留系统版本差异。

| 独立输入与预测一致 | iOS 16.0 | iOS 26.5 |
|---|---:|---:|
| 新增手势 | 4/4 | 6/6 |
| 原有手势 | 11/13 | 12/13 |
| 原有形状与遮挡 | 32/34 | 34/34 |

两版的空间双击、类型擦除双击、旧版缩放与旋转均触发回调，26.5 另验证新版缩放和旋转。原有手势中，普通拖动没有触发顺序组合，先长按再拖动才触发。对同一子视图纵拖，16.0 只有父列表滚动，首项 y 从 621.17 降到 334.50 pt；26.5 仅触发子视图，首项 y 保持 633.5 pt。16.0 的长按与轻点互斥区域轻点无回调，窄条下方两次边缘点击也无回调。偏差与[存档验收](ios-validation.md#路径和手势验收)一致。XCUITest 执行成功和预测命中率分别统计。

## 统一动作与页面摘要验收

2026-12-16，比较 `b546f38` 和本次工作树。正式规则见[操作与参数](../architecture/ui-snapshot.md#页面和操作)、[页面摘要](../architecture/tree-compression.md#页面摘要)。Android 直连 SDK 获取主线程计时，另用同一版 CLI 核对新旧 SDK 的快照。iOS 两版使用同一 CLI。以下 P50 / P95 单位为毫秒，Android 计 SDK 主线程，iOS 真实应用计一次 CLI 子进程的墙钟时间。

| 应用与场景 | 基线 | 本次 | 完整节点数 |
|---|---:|---:|---:|
| Signal 单聊末尾 | 5.63 / 8.66 | 4.60 / 6.62 | 370 |
| Operit 协议页顶部 | 5.69 / 8.49 | 4.77 / 5.88 | 26 |
| Operit 协议页底部 | 4.06 / 7.94 | 3.32 / 4.66 | 26 |
| Wikipedia 引导页 | 90.30 / 119.76 | 87.80 / 91.61 | 302 |
| Wikipedia 探索首页 | 120.08 / 144.64 | 104.03 / 108.49 | 748 |
| IceCubes 视频流首屏 | 739.63 / 777.36 | 748.92 / 802.26 | 17,057 |
| IceCubes 滚动后 | 459.18 / 480.40 | 437.30 / 484.34 | 10,844 → 10,350 |

- Android 37，逐版重建同一宿主，每个场景先预热 40 次，再以 5 Hz 采 40 次，按 [SDK 计时校验](../../e2e/android-performance.mjs)检查 240 份正式样本。Signal 的 2,000 条测试消息单聊和 Operit 协议页的节点、动作与坐标一致，只有 Signal 的相对时间随时钟改变。未接受 Operit 用户协议。并发构建时曾出现明显尾延迟，表中只比较最终一致条件下的复测。
- Compose 120 个无语义布局探针，预热 100 次、计时 500 次。与本轮最初的 getModifierInfo 实现对比，改用修饰符链后，1.7.8 每次分配 49,184 → 27,557 B，1.12.1 为 44,204 → 22,740 B。双击、单轴和二维拖动及禁用回归均通过。
- iOS 26.5，使用同一宿主分别链接两套静态库，每场景预热一次、测量 20 次。IceCubes 首屏节点数一致，动态内容有变化，滚动后两次加载范围不同。首屏旧版 142 个 unknown 在新版均识别为内部按键绑定，124 个独立手势修饰符新增 click，默认树带 click 的节点从 13 个增至 20 个。完整页面 7 项，旧 SDK 的摘要 5 项，新版 3 项。另一台存在无障碍虚拟节点的设备上，旧版两次因 CGRect.null 编码失败，新版首屏和滚动后各 20 次均成功，各保留一个位置不可用的节点。
- Wikipedia 探索首页按类名、来源、坐标、标识和文本匹配 748 个节点。6 个卡片集合新增 drag，摘要可见 2 个。业务 CollectionViewEditController 注册平移与 50 ms 长按，实际回调还检查命中条目、方向和编辑状态。新旧 SDK 在同一新版 CLI 上都是 11 个完整入口、7 个摘要入口，4 个隐藏根由展示层省略。引导页保留 2 个入口。

iOS 示例主线程和 Debug 包体的同源对照见[性能复测](ios-performance.md#统一动作和页面摘要复测)。

### 离线报告与输入结果

[Android 原生](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html) 54 份、[Android Flutter](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html) 25 份、[iOS 16.0](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-ios-16.0-review.html) 和 [26.5](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-ios-26.5-review.html) 各 20 份、[Flutter iOS 16.0](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-ios-16.0-review.html) 和 [26.5](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-ios-26.5-review.html) 各 26 份。逐份调用当前序列化器校验文本与 YAML，共 171 份一致，262 个完整页面引用均能定位原根。Android Switch 展示 click 和水平 drag，SeekBar 展示 setProgress。两版原生 iOS 各 55 个内部按键绑定保留在 JSON，默认树无 gesture=，模态内部平移不再输出 drag。

iOS 每版执行 47 点独立输入并核对最终快照的触点计划。16.0 一致 43 点、26.5 一致 46 点，差异同上节。已开启辅助功能的 16.0 设备在基线和新版均出现额外的无障碍点击节点，原脚本的精确断言失败。完整报告使用默认设置的同型号模拟器，未放宽断言。
