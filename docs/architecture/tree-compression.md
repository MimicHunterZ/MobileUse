# 单次 UI 快照的展示压缩

同一份完整快照可以生成紧凑文本、YAML 和 JSON。三种格式共用[展示树](../../packages/mobileuse-daemon/src/tree/tree-compression.ts)。压缩只影响展示，SDK 传输量、原始节点和引用保持不变。`find` 搜索完整树，离线报告直接复用冻结数据。见 [ADR 0003](../adr/0003-preserve-ui-node-structure.md)、[tree 命令](../../.agents/skills/mobileuse/references/tree.md)与[压缩实验](../research/tree-output.md)。

[Android 设备报告 B09](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#B09) 记录了 `mobileuse find --class EditText` 的结果。三个输入框的父节点 `@1035` 在压缩树中已折叠，仍可从搜索结果的 `parent` 字段定位。

## 处理顺序

1. **选根**。整树保持窗口顺序。指定节点取其原始子树，指定页面通过 `rootId` 取根。保留页面根索引用于判断子树内的页面边界，局部结果不输出整份 `pages`。
2. **处理可见性**。`--full` 保留全部已采集层级，直接进入第 6 步。压缩视图先处理显式根、隐藏、视口外和整层遮挡。进入计数汇总的分支不再参与分组。
3. **确定必须保留的节点**。先判断独立信息和结构边界，再区分开发者布局、框架内部包装和来源未知的节点。
4. **折叠纯布局**。从原树自底向上分析有效分支，保留原始路径供复查。重复分组恢复仅在此基础上补充保留项。
5. **生成展示树**。按最终保留集合从原树重新归约，重算计数归属。不得先丢掉包装引用，再从扁平文本猜测父子关系。
6. **执行限深**。按最终展示层级执行 `--depth`，再计算本次输出中可共享的属性和遮挡者。
7. **序列化**。区分结构变化与文本简写。省略 `folded` 字样不会改变节点保留集合。

### 页面摘要

[页面摘要](../../packages/mobileuse-daemon/src/tree/tree-pages.ts)在分组后、限深前生成。完整页面树仍提供全部 UI 锚点。隐藏根退出摘要时，独立子页提升到最近保留的上级。被遮挡或隐藏的祖先可能使归约提前结束，未找齐锚点时再检查跳过的分支。

仅在框架容器只有一个直接子页、双方都未标记模态且两个根都可定位时，才比较展示树的遍历区间。子区间必须嵌套在父区间内，且两者的内容节点计数相同。动作、文本、标识、角色、状态、手势和遮挡等信息会阻止错误折叠。没有容器标记的旧快照保留原有名称。`--full` 使用原始页面树。

## 可见性、计数与深度

所有数量只统计已采集内容，未构建的懒加载项不计入。

| 情况 | 行为与计数 |
|---|---|
| 显式指定的根 | 强制保留该节点，跳过针对根自身的隐藏、视口外和整层遮挡折叠。后代仍走正常规则。指定布局容器也能看到它自身。 |
| `hidden` | 整支省略，不继续统计后代。最近保留祖先累计一次 `+1 hidden`。即使该节点是遮挡者，其他节点的 `byId` 仍可指向它。 |
| `offscreen` | 省略自身，先归约子树，将保留下来的后代按原顺序提升。处在滚动祖先内且有方向时记 `above/below/left/right`，否则记 `offscreen`。没有保留下来的后代时整支只计一次，否则一并传递子树计数。 |
| `blocked` 且有子节点，并且是窗口根或自身无动作 | 保留被挡节点，折叠后代，记录 `collapsedBlocked` 和 `+M nodes`。M 从原树统计可见后代，不含自身，跳过隐藏和视口外整支。其他被挡节点保留遮挡关系并继续处理后代。 |
| 纯布局折叠 | 每个被折叠的包装节点贡献一次 `folded`，计数传给最近保留祖先。它表示折叠节点数，不表示开发者手写的布局深度。 |
| `--depth N` | N 为正整数，窗口根或显式根为第 1 层。达到上限时省略展示后代，用 `+M deeper` 统计被限深的展示节点数。已折叠的原始包装不再次计入。全量模式也遵守限深。 |

`mobileuse-daemon` 在分组恢复后按[部分裁剪规则](#部分裁剪)标注。只计算像素坐标下 `bounds` 与屏幕的交集，不读取触摸范围，也不改变保留决策。隐藏、视口外或没有有效面积的节点不标注。

计数只输出正值。JSON 在 `counters["@编号"]` 下记录，内部 `collapsedNodes` 对外为 `nodes`。保留祖先发生变化时，计数跟随原始分支重新归属，不在新旧祖先上重复计算。没有保留祖先的窗口不产生虚拟父节点。参见 [ADR 0002](../adr/0002-tree-output-and-offscreen-nodes.md)。

### 部分裁剪

紧凑文本和 YAML 只标记跨过屏幕边缘的节点。`clipped=bottom:43%` 表示节点下缘超出屏幕，布局矩形有 43% 的面积在屏幕内。多边裁剪按上、右、下、左排列，如 `clipped=top+right:25%`。比例四舍五入到整数，部分可见时限制在 1% 至 99%。展示树中父子布局矩形相同时只在父节点标记，单独查询子树会重新标记根。

比例不计屏幕内部的容器裁剪和其他控件的覆盖，也不表示文字可读程度或可点击面积。JSON 保留原始的 `bounds` 和 `screen`。

## 节点分类与折叠策略

**有效信息优先于创建来源。** 可见性处理后，同一节点同时承担布局和独立交互职责时，按业务与语义节点保留。创建来源只辅助解释布局。来源未知时保留“未知”判断，不根据系统类名推断创建者。

| 类别 | 默认压缩视图 | 完整视图 |
|---|---|---|
| 业务与语义节点 | 保留独立内容、动作、状态、分组和结构边界，以及对应的原始引用 | 保留 |
| 开发者布局节点 | 折叠纯包装。分叉可能承载内容归属，进入分组判断 | 保留 |
| 框架内部节点 | 忽略纯实现包装。独立语义、拦截或能区分内容的必要分组仍按其职责处理 | 保留 |

### 业务与语义节点

[现行保留条件](../../packages/mobileuse-daemon/src/tree/tree-compression.ts)满足任一即可。判断发生在可见性处理之后。

- 节点有动作，或有非空 `text`、`value`、`label`、`hint`。无文字的图标可以由动作或无障碍描述保留。
- 节点具有独立状态（显式 `checked`、已选中或已聚焦），或 `gesture` 为独立手势绑定。内部 `physicalButtonPress` 不单独保留节点。
- 节点为 `role=group`、禁用链上的首个禁用节点或带独立遮挡关系的节点。只继承禁用状态的纯布局包装仍可折叠。
- 窗口根、页面根、滚动容器、原始父子 `origin` 不同的挂载边界，以及弹窗和标签页等结构节点。当前实现还识别角色 `dialog/tab/tablist` 和名称中的 `Dialog/Popup/TabLayout/TabBar/WebView`。这些是既有兼容条件，新增分组算法不扩充组件清单。

保留节点自身的文字、动作、状态和标识归原引用。父子动作相同、矩形相同、标签重复、节点没有动作都不能单独作为合并依据。例如 Signal 的图片容器、缩略图、模糊占位图和实际图片仍分别展示。投票选项与票数按节点原序展示，不推断业务字段关系。

### 开发者布局节点

开发者创建的容器也可能只承担排版。按以下规则处理尚未保留的节点。

- 无有效分支时省略自身。一个有效分支时折叠自身，连续单分支逐层提升，保持子节点相对于其他兄弟的顺序。不能按包装层数设置保留阈值。
- 普通行、列、居中和层叠容器不因类型自动保留。具有多个有效分支时先记录候选，按[重复分组](#重复分组)决定是否恢复。已有业务组的内部行列无需因外层业务组重复而恢复。
- 唯一的布局容器可能解释重叠、裁剪或事件路径。默认保留交互节点及其关系，原始中间路径供按需查询。若容器本身具有独立语义，则在前一步已保留。

例如 Android B05 的六层手写 `FrameLayout` 默认全部折叠，按钮仍保留自身编号。Flutter 商品卡片保留 `ProductCard`、`GestureDetector` 和内部按钮，普通 `Column`、`Row` 只在需要解释布局时展开。

### 框架内部节点

主题传递、样式、绘制、焦点和语义桥接可能生成许多内部节点。只承担实现细节的节点按相同的零分支、单分支和多分支过程归约。不要因框架来源直接删除整个子树，也不要用固定类名、下划线前缀或包名前缀过滤。

以 Flutter 的 `ElevatedButton @4746` 为例，按钮和 `Text @4784` 间的主题、绘制、手势包装默认折叠。内部节点一旦具有独立动作、手势或遮挡证据，须保留能定位该信息的引用。透明控件即使没有动作也可能拦截触摸，不能删除指向它的关系。框架节点形成实际列表项边界时，允许恢复该节点作为分组代表。

### 可用的来源证据

| 框架 | 可用信息与边界 |
|---|---|
| Flutter | [本地创建信息](flutter.md) `flutter.local` 和 `role=group` 可辅助判断。缺少创建追踪时字段可能不存在。开发者创建的标准布局仍可折叠。 |
| Android View | 页面根、视图类型、资源条目名和原始层级可用于定位。普通系统类型也可由应用创建，资源 ID 不能证明布局作者。 |
| Compose | 基于已采集的未合并语义树、角色、动作和 `testTag`。没有进入快照的普通布局无法恢复。 |
| UIKit | 控制器根、运行时类型、挂载关系和标识可辅助定位。不要求业务使用某种 Cell、列表或栈组件。 |
| SwiftUI | 调试记录中的类型、布局、手势及挂载证据有助于解释结构。系统控件内部也有 Stack。共享几何范围不能单独确定控件归属。 |

`origin` 描述框架来源，`className` 描述实现类型。两者都不能直接证明实例创建位置。没有可靠来源证据时，使用相同的结构规则，保留完整路径。三端差异和反例见[来源调研](../research/tree-output.md#开发者布局和框架内部布局的识别)。能力采集遵守 [ADR 0006](../adr/0006-control-capabilities.md)。

## 重复分组

[重复分组检测](../../packages/mobileuse-daemon/src/tree/tree-groups.ts)只补回因折叠而丢失的分组。先确定不可折叠的节点，再在完整树上计算候选。比较期间保持初始保留集合不变，避免遍历顺序影响匹配。

1. **计算有效分支**。一条原始子分支只要含一个已保留节点就有效。自底向上跳过空分支和未保留的单分支包装，视口外节点只传递仍展示的后代。原有保留节点始终构成边界。其余有至少两条有效分支的节点作为分叉候选。
2. **确定同级范围**。在上一步的树中，同一个直接父节点下的候选才互相比较。父节点可以是保留节点或另一处分叉。不得跨页面、窗口或既有业务组匹配。
3. **提取有序特征**。从每个候选向下遍历，每条路径遇到首个已保留节点就停止。按原顺序记录这些节点的 `origin`、`role`、动作序列和 `text/value/label/hint` 各自是否非空、`state.scrollable` 是否为真。比较整个序列，忽略具体文案、业务 ID 和编号。
4. **选择分组代表**。从分叉点沿原始父链向上，只穿过与分叉点同 `origin`、同 `bounds`、未保留且仅有一条有效分支的包装。四个矩形分量在同一坐标系逐项相等。遇到已保留节点、另一分叉、视口外节点或任一条件不满足就停止。取走到的最外层原节点，无符合条件的包装时取分叉点自身。
5. **匹配同一对候选**。两者有序特征一致，代表节点的 `origin` 和 `className` 分别相等，且矩形有正面积并在横向或纵向完全分离。边缘接触允许，组内控件可以重叠。结构相同和空间分离必须由同一对满足。
6. **恢复原始分组**。双方代表的原编号加入保留集合，去重后按原树生成结果。每个代表只展示一次。没有匹配的候选仍折叠。单实例、异构列表项、几何缺失或重合都可能无法匹配。不要生成虚拟父节点、合并同名实例或补造未采集的节点。

Signal C-bottom 的输出摘录如下。两组表情各自保留数量，额外的 `+2` 仍在两组之外。这里摘出一条公共属性及对应分支，缩进从分支根开始。

```text
common:
  EmojiImageView id=reactions_pill_emoji
tree:
ReactionsConversationView @269733 id=reactions_view click +2 hidden
  LinearLayout @269742 +1 hidden
    EmojiImageView @269745 label="❤️"
    MaterialTextView @269743 id=reactions_pill_count "3"
  LinearLayout @269738 +1 hidden
    EmojiImageView @269741 label="👍"
    MaterialTextView @269739 id=reactions_pill_count "2"
  MaterialTextView @269735 id=reactions_pill_count "+2"
```

## 按引用渐进式展开

`mobileuse tree @N` 只展开目标及其后代。检查遮挡者时需要同时查看祖先或兄弟。例如下面的 Flutter 按钮被隐藏节点遮挡，默认展示只保留遮挡者编号。

```text
ElevatedButton @4746 click blocked by @4787
  Text @4784 "底层按钮"
```

从本次 `snapshotPath` 中查找两个编号，沿父链定位最近公共祖先。下图简写了完整文件中的层级。两个节点属于不同窗口时，应分别查看各自的窗口路径。

```text
Stack @4745
  ElevatedButton @4746 click blocked by @4787
    Text @4784 "底层按钮"
  Opacity @4786 hidden
    FilledButton @4787 hidden
```

若要检查该分支的当前内容，可在原会话中执行 `mobileuse tree @4745 --full --format json`。这会发起一次新采集。

## 展示格式与去重

### 现有 YAML 和 JSON

现有 YAML 1.2 的节点键为 `<simpleName> @<编号> [元数据]`，省略坐标和 App 信息。元数据依次为：

1. 与简短类名忽略大小写后仍不同的 `role`、`id`（`testId`）、`label`、`hint` 及容器自身的 `text`。
2. `disabled`、`checked` 或 `unchecked`、`selected`、`focused`。全量视图还显示 `hidden`、`offscreen` 及方向。
3. SDK 动作序列、遮挡关系和计数。计数顺序为 `folded`、`hidden`、`below`、`above`、`left`、`right`、`offscreen`、`deeper`、`nodes`。

[YAML 序列化](../../packages/mobileuse-daemon/src/tree/tree-service.ts)取首个非空 `text` 或 `value`。有子节点时用 `text="…"`，普通叶节点用冒号后的双引号字符串，无文字时只列节点。整层遮挡折叠时不输出叶节点标量。标识、描述和提示不充当正文。现有 YAML 单个文本字段超过 160 个 Unicode 码点时在前 160 个后追加 `…(len=N)`，全文见完整 JSON。

JSON 保持结构化字段和计数。紧凑文本的公共属性、遮挡简写及标点规则不改变 YAML 语法、JSON 字段或完整文件。格式入口和示例见[命令输出](../../.agents/skills/mobileuse/references/tree.md#输出)。

### 透明遮挡示例

以下为 [Flutter 设备报告透明遮挡场景](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html#stack) 的 YAML 与按引用新采集的 JSON 节选（`data.tree[0]`）。

```yaml
snapshotId: snap_10
snapshotPath: /Users/demo/.mobileuse/artifacts/emulator-5554/dev.mobileuse.snapshot_demo/tree-1797132783492-f9718124-46f1-4a0e-9cf2-419f6bbbfbe3.json
pages:
  - MainActivity @4576 [root=@4571]
tree:
  - DecorView @4571 [+3 folded, +1 hidden]:
      - RootWidget @4577 [+208 folded, +1 hidden]:
          - ElevatedButton @4746 [click, blocked by @4787 (FilledButton), +37 folded]:
              - Text @4784 [+1 folded]: "底层按钮"
          - Text @4859 [+1 folded]: "Snapshot / stack"
```

```json
{
  "id": 4787,
  "className": "flutter.FilledButton",
  "simpleName": "FilledButton",
  "bounds": { "x": 403, "y": 1242, "width": 274, "height": 126 },
  "state": { "enabled": true },
  "visibility": { "kind": "hidden" },
  "actions": [],
  "origin": "flutter",
  "flutter": { "local": true }
}
```

### 紧凑文本

`mobileuse tree` 或显式 `mobileuse tree --format text` 从最终展示树直接生成文本，不解析或替换已输出的 YAML。顶层沿用快照 ID、文件路径、焦点、页面及采集截断信息，按需附加 `common` 和 `blocker`，最后输出 `tree`。正文中的 `@数字`、换行和类似字段名的内容均作为字符串处理。

- 每个节点一行，保留 `类名 @编号`，每层两个空格。不使用列表短横线、属性方括号及属性间逗号。只含 ASCII 字母、数字、下划线、点和连字符的非空标识符可省略引号，其他标识符及字符串按 JSON 双引号规则转义。
- 节点上依次展示未提取的标识、标签、提示和动作，再列角色、状态、遮挡、计数及自身内容。去除 `folded` 字样，保留其他非零计数。原有 `role` 与类名相同或可由 Compose 的 `Compose.<role>` 精确还原时省略。保留 `role=group` 和其他提供额外信息的角色。
- 叶节点正文放在行尾，容器自身正文显式写作 `text="…"`。不将子节点文字提升到父控件，不跨节点合并同名内容。字符串按采集值输出，不应用 YAML 的长度限制。差异见[完整性检查](#完整性检查)。

以下为 [自绘图表的历史快照](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#A20) 的默认输出示例，路径按当前目录结构展示。

```text
snapshotId: snap_20
snapshotPath: /Users/demo/.mobileuse/artifacts/emulator-5554/io.github.mimichunterz.mobileuse.demo/tree-1797133100988-c939dc90-52a7-4de3-b16a-ee5012237503.json
pages:
  CaseScenarioActivity @351 root=@337
tree:
DecorView @337 +1 hidden
  Button @342 click "返回目录"
  TextView @343 "A20  自绘 View 与虚拟子节点"
  ScrollView @344 scrollable
    ChartBar @347 click value="40/100" "一季度"
    ChartBar @348 click value="85/100" "二季度"
  TextView @349 "预期：AccessibilityNodeProvider 的图表虚拟子节点可见。"
```

### 公共属性 common

1. 仅扫描本次最终输出的节点，按 `simpleName` 建立声明。若同名实例对应多个 `origin` 或 `className`，整类跳过。同一个已采集节点只计一次。
2. 仅对多个实例计算交集。逐字段比较非空 `testId`、`label`、`hint`，比较完整有序的非空 `actions` 及其展示参数。缺失、值不同或动作顺序不同的字段继续逐行展示，其他完全相同的字段仍可共享。使用原值比较，不比较截断后的前缀。
3. 声明按类首次出现顺序输出。按 UTF-8 字节计算，先排除声明行开销不小于省去内容的类，再计入整个 `common` 标题、缩进和换行。整体没有缩短时保留逐行属性。
4. 相同字段只在一处出现。展开时把对应类的声明补回每个实例。引用、正文、值、状态、角色、手势、遮挡和计数始终属于各节点。不同查询独立计算，子树不需要查阅上一次输出。

### 遮挡简写 blocker

以本次展示节点上的 `visibility.byId` 为准。一个弹窗可包含多个实际遮挡者。仅部分覆盖的 `occlusion` 证据不产生新的遮挡标记。

| 展示范围内的关系 | 紧凑文本 |
|---|---|
| 无关系 | 不输出声明 |
| 仅一条关系，或有多个不同遮挡者 | 逐行写 `blocked by @N` 或 `blocked? by @N` |
| 多条关系且所有 `byId` 相同 | 顶层写一次 `blocker: @N`，对应行只写 `blocked` 或 `blocked?` |

问号逐节点对应 `inferred: true`，无问号表示未标为推断。遮挡状态不沿父子关系继承。整层折叠仍保留 `+M nodes`。紧凑文本省略遮挡者类名，不额外列多遮挡者字典。遮挡者在隐藏分支、限深范围外或其他子树时，仍按原编号从同一完整快照解析。

[Flutter 底部面板](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html#sheet)的原型输出如下，省略快照头和页面列表。五个按钮共享一个遮挡者。五处 ` click` 共 30 字节，单独为该类添加 `common` 标题和声明行需要 31 字节，因此动作保留在实例上。

```text
blocker: @6865
tree:
DecorView @6440 +1 hidden
  RootWidget @6446
    ElevatedButton @6615 click blocked
      Text @6653 "编辑 0"
    ElevatedButton @6655 click blocked
      Text @6693 "编辑 1"
    ElevatedButton @6695 click blocked
      Text @6733 "编辑 2"
    ElevatedButton @6735 click blocked
      Text @6773 "编辑 3"
    ElevatedButton @6775 click blocked
      Text @6813 "编辑 4"
    Text @6847 "Snapshot / sheet"
    ModalBarrier @6865 click
    FilledButton @6933 click
      Text @6971 "应用筛选"
```

## 完整性检查

保留条件在分组前生效。以下字段写法用于紧凑文本。完整 JSON 仍保留 SDK 提供的字段。

| 字段 | 处理 |
|---|---|
| `text` 和 `value` | 原值不同且均非空时保留正文和具名 `value`，如 `ChartBar @347 click value="40/100" "一季度"`。同值不重复展示。只有值时保留 `value` 字段名。 |
| 独立状态 | 显式选中、聚焦、勾选和未勾选均可独立保留节点，`checked=false` 与字段缺失分开。仅继承禁用状态时仍允许折叠纯布局包装。 |
| 只有 `testId` | 标识单独存在不触发保留。仍可用 `find --id` 和显式根定位。 |
| 手势和拦截 | `gesture` 符合协议时，保留独立绑定引用，操作统一由 `actions` 展示。仅在 JSON 保留底层手势，未解析的 `unknown` 不推断动作。结合无动作遮挡层的编号和计数定位拦截者。路径不产生额外 `click`。 |
| 滚动 | `scrollable` 来自 `state.scrollable`，表示滚动容器。`scroll` 来自 `actions`，表示当前动作。前者可独立出现，例如空列表或不足一屏的内容。 |

## 输入后的展示树差异

[操作后的界面差异](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)默认比较两份压缩后的展示树。`--format json` 比较两份完整树。

```text
tap @65 sent
snapshotId: snap_02
snapshotPath: /tmp/demo/tree.json
diff:
  RecyclerView @50 id=cart
    - @71
    Row @62 id=product
      ~ Text @64 "2"
      + Button @66 id=discount click "使用优惠券"
  ~ Switch @12 id=notification checked
```

| 标记 | 展示规则 |
|---|---|
| `+` | 节点进入展示树。保留直接父节点。整棵新增子树只标记根，后代按紧凑树格式缩进展开。 |
| `-` | 节点离开展示树。只写引用，整棵移除的子树只列根引用。 |
| `~` | 已有节点显示类名、引用、当前 `testId` 和变化字段的新值。字段清除用 `字段=null`，状态反转用 `enabled`、`unchecked` 或 `focused=false` 等表示。 |
| 无标记 | 新增子树内表示随根一起新增的后代。其他位置仅提供归属，保留类名、引用和 `testId`。 |

普通属性修改省略祖先。列表内的增删改保留最近的可滚动容器和对应列表项（展示树中的直接子节点），删除时按原归属展示。列表项跨列表移动并移除子节点时，原列表下显示该项及删除记录，新列表下显示该项的新位置。省略无关兄弟节点。节点滚出屏幕也会显示为移除，再次进入时仍可能沿用原引用。

[屏幕裁剪标记](#部分裁剪)变化时显示新值，标记消失时显示 `clipped=null`。展示计数变化时显示当前总数，如 `+3 below`，归零时显示 `below=0`。节点增删和计数变化同时发生时，两者都显示。

文本关注内容、状态、操作能力、遮挡、页面与屏幕变化。换父节点或同级相对顺序改变时显示新位置，单纯插入或移除引起的后续索引偏移不逐项列出。原始坐标、内部包装层和隐藏节点等细节可通过 JSON 查看。

## 实现与验收

1. **离线对照**。用同一份完整 JSON 对照[树服务测试](../../packages/mobileuse-daemon/src/tree/tree-service.test.ts)和[设备验收样本](ui-snapshot.md#7-设备验收)。覆盖显式隐藏根、视口外后代提升、禁用链、跨框架挂载、页面根、遮挡整层、局部查询和限深。核对各格式使用相同的快照编号和引用，原始文件内容不变。
2. **验证结构**。先在不限深视图移除新增分组并按序提升子节点，逐项核对原节点编号、父子关系、兄弟顺序、独立动作、文本来源与遮挡关系。检查非 `folded` 计数总量及其新归属。再按新层级验证 `deeper`。不能用限深后行数相等代替结构验证。
3. **验证序列化**。从紧凑文本反向展开公共属性和遮挡编号，与同次逐行结果逐字段比较。覆盖同名异来源、同类缺字段、动作顺序不同、单实例、局部查询、同一遮挡者的不同推断标记、正文中的特殊字符和长文本。用同一批样本分别统计结构变化和排版变化。
4. **核对回归案例**。Signal 的图片引用和投票选项保持独立，表情与数量归属正确。Wikipedia 保留两张外层卡片，重合的底栏视图不重复展开。IceCubes 列表项保持分组。SwiftUI 的 `layers` 在两个系统版本都恢复三组叠放按钮。Flutter 商品卡片不重复补入行列，Android B05 不恢复六层纯包装。样本编号和实验口径见[分组实验](../research/tree-output.md#重复分组离线实验)。
