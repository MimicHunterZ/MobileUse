# SwiftUI 实例跟踪与 AttributeGraph 单次采集

**[ADR 0018](../adr/0018-swiftui-attributegraph-identity.md) 已接入 iOS Debug SDK。** 现行机制见 [SwiftUI 采集](../architecture/ui-snapshot.md#swiftui)，正式版实测见[正式接入验收](#正式接入验收)。下文保留 2026-12-20 基于 `58ee7f1` 的原型与离线对照。

原始问题是架构审查第 5 项。SwiftUI 内部记录缺少唯一证据时，SDK 每次发新号，固定子节点的 `parent` 也跟着变。新方案在两个 Demo 消除了这类变化。Ice Cubes 真实时间线组件每次换号从 874 降到 36，62 个动作节点全部保号。**优化目标是业务组件和可操作目标的可靠跟踪。** 接受内部修饰器的剩余冲突，不再为消除这 36 个编号扩大调研。

## 接手入口

1. 先读 [ADR 0017 的引用语义](../adr/0017-session-node-references.md#引用与身份)和 [ADR 0018 的实施边界](../adr/0018-swiftui-attributegraph-identity.md)。保留现有挂载、动作归属、选点和错误分类。此次只改 iOS SDK 及相应构建、测试、文档。
2. 原型和原始数据在本仓库本地 `artifacts/swiftui-identity-20261220/`。该目录按项目约定由 Git 忽略。换机器或工作树时，从原工作树复制该目录，或在仓库根目录解开 `artifacts/swiftui-identity-20261220.zip`。先看目录内的 `README.md` 与校验清单。
3. **从 `perf26.zip` 的 `Sources/MobileUseUIKit/` 入手。** `Probe.swift` 取图与遍历，`Reader.swift` 读值，`SwiftUIProvider.swift` 串联解析，`SwiftUIIdentity.swift` 构造候选。对照 `ios16-perf.zip` 中的 `graph/Sources/` 与 `native/Sources/`。两个版本的性能原型共同使用自有记录 `Tagged`，可省去直接构造系统私有 Swift 类型的依赖。实验开关、计时驱动、强制解包及硬编码路径留在实验材料中。
4. 正式实现从 [SwiftUIAttributeGraph](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIAttributeGraph.swift) 进入，经 [SwiftUIProvider](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift) 解析与计数，由 [NodeRegistry](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift) 延续会话绑定。

### 离线复核

在仓库根目录执行以下命令。Python 校验直接读取存档，不启动设备。最后一条命令使用当前工作树的 TypeScript 源码与既有依赖，记录基线用 Node 24.21.0。比较时只忽略首行提交号。基线和逐轮结果见 `ref-replay.txt`。

```bash
set -o pipefail
D="$PWD/artifacts/swiftui-identity-20261220"
(cd "$D" && shasum -a 256 -c SHA256SUMS)
python3 "$D/verify.py"
MOBILEUSE_ROOT="$PWD" bash "$D/ref-replay.sh" "$D/ios16-single-pass.zip" \
  | sed '1d' | diff -u <(sed '1d' "$D/ref-replay.txt") -
```

| 核对内容 | 本地包与入口 |
|---|---|
| 原始换号原因、静态与点击对照 | `ios16-historical.zip`、`ios16-causes.zip` 的 `summary.md`、`probe.patch` |
| 16.0 注册表和旧号拒绝 | `ios16-single-pass.zip` 的 `sdkcase/registry.py` 及原始 SDK 响应。内层 `sdk-compare.zip` 是只换数据源的对照 |
| 26.5 弱属性判活、单次读取与双列表点击 | `ag-direct.zip`、`ag-single.zip` 的日志、Swift/C 原型和核验程序 |
| 离屏、删除重插、同型兄弟和跨宿主副本 | `ios16-lazy.zip`、`ag-scroll.zip`、`ag-tree-evidence.zip`、`ag-scope-replay.zip` |
| 两版性能、真实应用碰撞与内存 | `ios16-perf.zip`、`perf26.zip`、`ice-perf.zip` 的 `report.md`、原始输出及统计脚本。Ice Cubes 的 `check-trace.py` 核对 30 轮冲突 |

## 实施依据

### 单次读取

原版 [SwiftUIProvider](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift) 调用宿主的 `_viewDebugData()`，解析时将子树证据合入祖先，[SwiftUIIdentity](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIIdentity.swift) 优先用子绘制项，触摸手势统一为同一类。父子可能同键。另取一棵属性图再按顺序关联同样有问题。早期离线样本共 517 次宿主采集、57,859 条记录，其中 66 组兄弟的完整有序类型子树相同，涉及 23,123 条记录。只核对深度和类型会漏掉整组互换。这是结构校验的盲区，实验未观察到真实错序。

| 环节 | 原型已验证的做法 | 接入注意事项 |
|---|---|---|
| 取得根图 | 16.0 沿宿主及父类镜像找 `viewGraph`，经父类的 `data.rootSubgraph` 取根。26.5 用 `_UIHostingView.viewGraph` 和 `GraphHost.rootSubgraph` 的 getter，含 `CellHostingView` | 在主线程保留图对象直至读取完成。26.5 的 `globalSubgraph` 在对照中给出空根。避免固定宿主字段层数 |
| 同源遍历 | `AGSubgraphGetTreeRoot` 起始，按 child iterator 顺序遍历。与两版系统行为一致，flags 最低位置位、无属性或无元类型的元素不生成记录，子元素提升至当前层 | 保留完整顺序、现有取消与失败传播。身份和值来自同一元素，系统树只用作实验对照 |
| 读取属性 | 通过 `AGTreeElementGetValue/GetType` 取得主属性与元类型，值迭代器取得附加属性。按实际元类型以 `AGGraphGetValue` 和 `_openExistential` 在本次读取内复制值 | 保留原解析器所需的 type、value、position、size、transform、environment、phase、displayList、layoutComputer。16.0 的 position 和 size、26.5 的 size 取包装对象的 value。不要跨帧保存裸地址 |
| 复核属性 | `AGCreateWeakAttribute` 取得完整弱属性，`AGWeakAttributeGetAttribute` 核对当前属性。读取 `AGAttributeNil`，原型观察值为 2 | 保留完整弱属性中的代次信息。区分当前元素无有效候选、旧属性失效与整次采集失败。勿把示例的数值阈值和结构偏移当作系统契约 |
| 登记身份 | 精确元类型使用含泛型实参的 `ObjectIdentifier`。在实际输出节点上取身份，宿主内先计数再调用 [NodeRegistry.idForCandidate](../../sdk/ios/Sources/MobileUseCore/NodeRegistry.swift#L154) | 按钮的动作和归属记录可以不同。保留原有归属算法。树序号、业务 ID、位置、文字和测试令牌只用于独立核验 |

**兼容边界。** 实测为 Apple Silicon、Xcode 26.6、Debug、arm64 模拟器，部署目标 iOS 15.0，运行 iOS 16.0 (20A360) 与 26.5 (23F77)。两版默认 `SWIFTUI_VIEW_DEBUG=511`，保留[宿主已有配置](../../sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m#L47)。16.0 的系统记录缺少可绑定的初始化和赋值入口。26.5 的 `ag-single.zip` 使用私有初始化函数和 setter 构造了真实 `_ViewDebug.Data`，性能版改用了 `Tagged`。两版都依赖私有符号、迭代器布局、动态值和调用约定。普通 Debug 宿主无需业务插桩。

iOS 27.0、27.1 真机 SDK 镜像的 [SwiftUI](https://github.com/xybp888/iOS-SDKs/blob/e006ed40fc54e646622695c057bf430cc4babd57/iPhoneOS27.0.sdk/System/Library/Frameworks/SwiftUI.framework/SwiftUI.tbd#L3056)、[SwiftUICore](https://github.com/xybp888/iOS-SDKs/blob/e006ed40fc54e646622695c057bf430cc4babd57/iPhoneOS27.0.sdk/System/Library/Frameworks/SwiftUICore.framework/SwiftUICore.tbd#L55688)、[AttributeGraph](https://github.com/xybp888/iOS-SDKs/blob/e006ed40fc54e646622695c057bf430cc4babd57/iPhoneOS27.1.sdk/System/Library/PrivateFrameworks/AttributeGraph.framework/AttributeGraph.tbd#L10-L130) 列有上述遍历和读取入口。[27.2 符号表](https://raw.githubusercontent.com/xybp888/iOS-SDKs/master/iPhoneOS27.2.sdk/System/Library/PrivateFrameworks/AttributeGraph.framework/AttributeGraph.tbd)仅核过根、主值、创建和解析弱属性四个符号。iOS 16.1、18.5、26.5 的真机 SDK 符号表也核对过上述四个核心入口。模拟器运行覆盖见下节。

**接入边界。** [SwiftPM](../../Package.swift) 与 [Flutter CocoaPods](../../sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter.podspec) 共用 [MobileUseRuntime.h](../../sdk/ios/Sources/MobileUseRuntime/include/MobileUseRuntime.h) 的迭代器布局和 `swiftcall` 桥。宿主取图优先使用成对的 getter，缺少 getter 时沿继承链读取同一根子图。所有环境只遍历一次 AttributeGraph。未保留原型中的原生记录对照路径。单个弱属性复核失败只影响该节点的可复用性。

### 注册表与错误

[SimulatorSession](../../sdk/ios/Sources/MobileUseTransport/SimulatorSession.swift) 每次延续上一份有效注册表，验证目标后释放当次观察结果。取消、失败、迟到请求不得推进绑定。两版原型都保留了原注册表。现行缺证据为 `NOT_HITTABLE`、候选冲突为 `AMBIGUOUS`、已释放或不属于该会话为 `STALE_REF`。宿主仍在但旧属性无法复核时，16.0 原型拒绝旧号并返回 `NOT_HITTABLE`。弱属性失效本身不能证明外层控件已销毁。

[NodeRegistryTests](../../sdk/ios/Tests/MobileUseCoreTests/NodeRegistryTests.swift) 覆盖跨宿主独立编号、原候选冲突后恢复、临时号持续拒绝及证据失效。原型对存活宿主下的历史弱属性键缺少回收策略，正式实现见[实时节点查询](../architecture/live-node-queries.md#2-让手势读取当前几何)。

## 从原始问题到验证结果

### 换号与差异

报告第 5 项的进程内构造实验固定宿主和子项，让父项每次无键。100 次后仍可换算 102 个编号，99 次比较每次一增、一删、一个父编号变化。历史 iOS 16 Demo 在 `d280c1d` 的 `snap_05 → 06` 和 `snap_42 → 43` 也出现了仅编号变化。另在 `58ee7f1` 独立采集静态页面和点击后的页面，两种条件都复现。

- 32 个换号节点包括 24 个无障碍修饰器、4 个手势、2 个透明度效果和 2 个无键形状。附加自身绘制项多识别 0 个，手势元类型能区分样例的 4 个手势。无障碍 `storage` 静止时能区分 24 个，更新后只剩 15 个原对象。持续存在的按钮也曾更换两次 storage。
- iOS 16 首先保持原编号规则，只切换调试记录来源。24 对采集共 4,158 条 SwiftUI 记录、4,542 个 SDK 节点，完整 `UiGetTreeResult` 逐字段一致。再换成新身份键，两个页面每页采集 6 次，在第 2、4 次后点击。每次相邻比较，`swiftui` 的 12/72、`gestures` 的 20/197 个 SwiftUI 节点换号均降到 0。全树节点分别为 79 和 228。
- 26.5 原解析器对照 4,321 条记录，类型、字段集合、文字、几何与动作归属一致。其中 192 条主值可直接比较，其余核对动态类型和解析字段。该样本未读到 displayList。

将 16.0 两页两组共 24 份完整 SDK 响应交给基线版本的 [RefSpace](../../packages/mobileuse-daemon/src/snapshot/ref-space.ts) 和 [describeChanges](../../packages/mobileuse-daemon/src/snapshot/changes.ts) 离线回放。每行累计 5 轮，首帧不计新增。仅 `parent` 一列是 changed 的子集。

| 页面 | 方案 | 新增映射 | added | removed | changed | 仅 parent |
|---|---|---:|---:|---:|---:|---:|
| swiftui | 原版 | 60 | 60 | 60 | 40 | 40 |
| swiftui | 单遍 | 0 | 0 | 0 | 0 | 0 |
| gestures | 原版 | 100 | 100 | 100 | 95 | 87 |
| gestures | 单遍 | 0 | 0 | 0 | 10 | 0 |

10 条剩余变化是 8 条 bounds、1 条 bounds 和 text、1 条 text。该实验核对数据处理，未通过真实 CLI 写出响应或推进基线。

### 重建与滚动

[Apple 对身份和生命周期的说明](https://developer.apple.com/videos/play/wwdc2021/10022/)用于设计独立预期。下列现象均来自模拟器隔离样例。

| 场景 | 结果与约束 |
|---|---|
| 同位置同名条件分支、整按钮切换 `.id` | 16.0 原注册表实际拒绝旧号。26.5 六帧中重建按钮子树的 765 次历史弱属性查询均失效，其他 480 次仍有效 |
| 谨防数值复用 | 26.5 第 4、6 帧同类文字同时复用树元素 47584、属性 47569 和元类型，页代次 15 → 19。实际查询旧弱属性 64424557009 得空值 2，新弱属性 81604426193 得 47569 |
| 仅标签 `Text.id` 改变 | 外层动作记录保留、旧文字失效。六条内部修饰器曾更换树元素但保留弱属性，故不能将属性存活等同于整棵子树未变 |
| 列表重排 | 稳定数据 ID 下属性随行移动，按下标时属性留在原位置而内容变更。按运行时实例解释，不把业务数据加入身份键 |
| `LazyVStack` 删除再插入 | 旧记录和状态可仍在缓存。16.0 原 SDK 读到按钮空几何且文字隐藏，26.5 见祖先隐藏复用标记。原位置坐标点击可能触发另一行，未复现引用点击误发 |
| `List` 滚出再返回 | 16.0 状态与回调可保留而宿主已换，旧属性失效。14 个复用宿主各有 28 条外层包装记录保留但业务行变化。26.5 可见动作与缓存副本可共用属性和子图，两个列表还可共用根图 |

26.5 显式按钮列表离线回放 257 次跨帧组合，严格同宿主时有 84 个可见候选。允许迁移后为 177 个，增加的 93 次中 42 次原宿主已换绑，51 次有隐藏副本。双列表样例另按图、子图、原滚动容器和可见性挑选，用 Indigo 点击两次均命中原行并核对 UUID。这是放弃的迁移方案的可行性记录。当前选定方案接受少找回部分旧号，按新采集记录操作，避免把副本判定引入引用契约。

[LookInside 的图层关联](https://github.com/LookInsideApp/LookInside/blob/6b7c812aee07df0eea3ec108f07da4f5639015bd/LookInside/Hierarchy/HierarchyDataSource.swift#L919-L1015)用于当前界面的渲染查找，[手势调试](https://lookinside-app.com/docs/gesture-debug)可辅助核对事件。预览的[源码选择](https://developer.apple.com/documentation/xcode/interacting-with-previews-in-the-canvas)与[源码标记实验](live-target-resolution.md#源码调用行与实例身份)定位表达式。本机 Xcode 26.6 的预览工具通过 `SelectionRewriter` 生成 `__designTimeSelection` 标记和选择区，普通 Ice Cubes Debug 产物含 33 个预览注册项但未检出 designTime 符号。同一条 `ForEach` 表达式会生成多行，这些手段均未被采用为生命周期证据。

## 性能与剩余冲突

2026-12-20，SwiftPM Debug，原版和单遍版各独立启动 4 次，按 ABBA、BAAB 交替。每次预热 5 次，再测 25 次，每页每版 100 个正式样本。主线程计 `MobileUseUIKit.getTree`，总耗时从切换主线程前到完整响应编码结束，包括注册表与调度。单位 ms，表格为 P50 / P95。未测 RPC、CLI、写文件或 `mobileuse-daemon` 内存。16.0 使用两份同配置构建，26.5 使用同一二进制切换模式。只在同一页面同一系统内比较。

| 模拟器与页面 | 全树节点 | 原主线程 | 单遍主线程 | 原总耗时 | 单遍总耗时 |
|---|---:|---:|---:|---:|---:|
| 16.0 swiftui | 79 | 1.59 / 1.98 | 1.69 / 2.00 | 2.08 / 2.60 | 2.24 / 2.78 |
| 16.0 gestures | 228 | 5.00 / 5.96 | 4.74 / 5.56 | 6.37 / 7.93 | 6.15 / 7.80 |
| 16.0 regions | 445 | 9.19 / 9.59 | 9.50 / 14.09 | 11.62 / 12.22 | 12.23 / 17.66 |
| 16.0 regions 独立复测 | 445 | 10.12 / 12.05 | 10.29 / 14.40 | 12.78 / 15.06 | 13.52 / 20.28 |
| 26.5 稳定页 | 155 | 2.75 / 3.04 | 2.19 / 2.55 | 3.49 / 3.81 | 2.89 / 3.67 |
| 26.5 万行列表初始视口 | 254 | 5.63 / 9.00 | 3.58 / 4.22 | 7.28 / 10.93 | 4.71 / 6.22 |
| 26.5 Ice Cubes 时间线 | 3,859 | 97.59 / 112.29 | 74.64 / 90.04 | 120.76 / 143.26 | 94.79 / 120.20 |

- **Demo。** 16.0 三页原有 12、20、49 个换号均降至 0。regions 首轮两个慢批次接近其他构建，错开后复测 P95 仍回退，原因未定。26.5 两个 Demo 的两种方案原本均无换号，32 份首尾响应同场景逐字段相等。万行指数据源长度。
- **真实组件。** 独立宿主链接 IceCubesApp `26e5470` 的 `TimelineListView`、`TimelineViewModel`、`StatusesListView`、`StatusRowView`，固定 50 条本地帖子，未登录。与[完整应用的联网页面](tree-output.md#与-codex-computer-use-对照)分开看。稳定首屏含 16 个 SwiftUI 宿主、3,746 条 SwiftUI 记录、3,859 个视图节点及 3 个页面。16 份正式首尾响应按树内关系统一编号，排除请求 UUID、maxLocalId 和 sceneId 后逐字段相等。主线程 P50 降低 23.5%。其中记录读取 11.14 → 13.62，解析 39.90 → 21.39，节点生成 28.24 → 22.30。直接读取 Tagged 字段和简化身份聚合也影响耗时。
- **真实冲突。** 每轮新发 SwiftUI 编号 874 → 36（减少 95.9%）。原版首尾 6 个可点击的 AddGestureModifier 换号，单遍版 62 个动作节点均保号。独立追踪 30 轮，6 个帖子行宿主各有 6 个无动作 `EmptyModifier` 共用相同非零弱属性和元类型，宿主内候选数恒为 6。36 个直接子项 `ModifiedContent` 本身保号，父编号变化。早期 57,859 条样本中组合键无冲突的结论只适用于那批数据。这里验证了必须保留候选计数和歧义拒绝。

### 连续采集

16.0 gestures 各两次启动、每次 300 轮，末次物理占用相对首采前的增量中位数 3.055 → 3.023 MiB，最大局部编号 6,209 → 229。26.5 两个 Demo 单遍版峰值 RSS 均高约 3.55 MiB，第 30 次物理占用差异分别为 +0.008、−0.336 MiB。

Ice Cubes 两版各另启一个进程，连续采集 300 次，沿用 `NodeRegistry(continuing:)` 和 `releaseObservations`。下表取进程级 `phys_footprint`（MiB）及 SDK 的 `maxLocalId`。最大编号是已发放编号上界，不能换算成活对象数量。

| 轮次 | 原物理占用 | 单遍物理占用 | 原最大编号 | 单遍最大编号 |
|---:|---:|---:|---:|---:|
| 6 | 43.89 | 41.53 | 7,944 | 4,042 |
| 30 | 43.78 | 41.28 | 28,920 | 4,906 |
| 100 | 43.83 | 41.21 | 90,100 | 7,426 |
| 200 | 43.71 | 41.19 | 177,500 | 11,026 |
| 300 | 43.71 | 46.46 | 264,900 | 14,626 |

原型单遍版第 292 至 297 次物理占用从 41.16 升至 46.66 MiB，同期 RSS 从 297.61 降至 286.73 MiB。此后只观测 3 轮和 100 ms 空闲，原因及持续性未知。既有数据支持编号增长放缓。正式版的长会话和持续重建结果见下节。

## 正式接入验收

2026-12-20，以 `7ab9984` 为实施基线，在 Xcode 26.6、Apple Silicon、iOS 16.0 与 26.5 模拟器上运行正式 SDK。SwiftUI 支持范围为 iOS 16.0 及以上模拟器。SwiftPM 的模拟器和真机编译目标仍为 iOS 15.0。Flutter 单模块检查、SwiftPM 和 CocoaPods 动态与静态链接构建通过。

| 入口 | 实测结果 |
|---|---|
| [引用与重建](../../e2e/ios/identity.e2e.ts) | `find` 返回的按钮连续点击两次，按应用写出的令牌序列核对两次回调。首份结果为 full，后一次 diff 以它为基线。仅替换标签并移动按钮后，原按钮保号且命中原 `@State` 令牌，旧文字拒发。切换整按钮 `.id`、同名分支替换、按同一数据 ID 删除重插后令牌变化，旧号返回 `NOT_HITTABLE` 和 `not_sent`。列表重排后原文字引用跟随原行。 |
| [手势](../../e2e/ios/swiftui-tap.e2e.ts)与[滚动](../../e2e/ios/swipe.e2e.ts) | 两组嵌套手势都能分别按原引用展开和点击。高优先级手势只回调父项，同时手势回调父子两项。横拖与纵向滚动验证通过。懒加载首行滚出后仍有隐藏缓存记录，点击返回 `UNSUPPORTED` 和 `not_sent`。 |
| 宿主切换 | 两个存活的 `UIHostingController` 在同一位置轮流挂载同名按钮。切到另一宿主后，原号返回 `NOT_HITTABLE`，输入为 `not_sent`。切回后原号与 `@State` 令牌同时恢复，按原引用点击仅增加原宿主的计数。 |
| [会话与掩码](ios-validation.md#应用会话与快照验收) | 应用重新启动后旧号返回 `STALE_REF`。掩码 63 下原按钮可展开和点击，静态页无新增、移除、变化。直接读图曾在掩码 31、55、35 下读到预设之外的字段，按掩码选择附加属性后恢复既有错误分类。 |
| [同键冲突](live-target-resolution.md#会话引用唯一性验证) | 两个静态 `Label` 在两版均产生真实冲突，`tree @ref` 和 `tap @ref` 返回 `AMBIGUOUS`，输入为 `not_sent`。真实 CLI 读取 Ice Cubes 固定时间线，稳定后连续两帧仅 36 个 `EmptyModifier` 换号，抽查其中两个引用均拒发。62 个动作节点保号。完整快照使用现有 `snapshotPath` 校验。 |

### 正式版性能

复用上文的宿主、计时范围与预热方式，每页单独启动 4 次，共 100 个正式样本。表中为主线程采集和 SDK 总耗时的 P50 / P95，单位 ms。原版数据沿用上文存档。两批采集时间不同，耗时差异也受机器负载影响。

| 模拟器与页面 | 视图节点 | 主线程 | SDK 总耗时 | 每轮新发 SwiftUI 编号 |
|---|---:|---:|---:|---:|
| 16.0 swiftui | 79 | 1.30 / 1.46 | 1.86 / 2.09 | 0 |
| 16.0 gestures | 228 | 3.94 / 4.48 | 5.52 / 7.05 | 0 |
| 16.0 regions | 445 | 7.47 / 7.89 | 10.41 / 11.12 | 0 |
| 26.5 稳定页 | 155 | 1.92 / 2.68 | 2.81 / 3.90 | 0 |
| 26.5 万行列表初始视口 | 254 | 3.18 / 3.74 | 4.82 / 5.81 | 0 |
| 26.5 Ice Cubes 时间线 | 3,859 | 62.10 / 69.65 | 85.67 / 105.49 | 36 |

16.0 三页相邻帧的换号分别从 12、20、49 降到 0。`regions` 主线程 P95 在原版为 9.59 ms、单遍原型为 14.09 ms，原型独立复测为 14.40 ms。正式版与原版同步换算 `id`、`rootId` 和遮挡引用，排除请求标识、`sceneId` 和 `maxLocalId` 后，三页各 3 帧均与原版完整响应一致。

26.5 两个 Demo 与不同进程中的旧存档相比，部分行的遍历顺序和文字宽度有变化，对应位置的文字与几何随之变化。为排除宿主状态的影响，在隔离对照构建中用同一进程的系统调试记录与 AttributeGraph 分别生成完整树，两页的顺序、字段和树内引用一致。正式产物只保留 AttributeGraph。Ice Cubes 的首尾响应与原始对照一致，换号集中在 36 个无动作修饰器，其 36 个直接子项只改变父编号。

### 长会话

在独立宿主中固定 `UIHostingController`，连续 1,000 次更换按钮 `.id` 后调用正式采集器，每次延续上轮注册表并释放观察对象。两个系统上按钮均获得 1,000 个不同编号，首个旧号在其余 999 轮均返回 `NOT_HITTABLE`。此组使用默认掩码 `511`，在补齐宿主掩码筛选前执行。第 6 至 1,000 轮，16.0 和 26.5 注册表的虚拟键数量分别固定为 45 和 62，进程物理占用分别为 23.22 → 24.70 MiB、18.49 → 18.16 MiB。宿主存活时，历史拒绝原因仍保存在按编号组织的 `IndexSet` 中。

16.0 的 `gestures` 独立启动两次，各连续采集 300 轮，最大局部编号均为 229，物理占用相对首次采集前的增量中位数为 2.35 MiB。

26.5 的 Ice Cubes 固定时间线连续采集 300 轮。第 6 至 300 轮，最大局部编号从 4,042 增至 14,626，每轮新增 36 个冲突编号。物理占用从 41.52 增至 46.10 MiB，RSS 从 296.14 降至 287.02 MiB。物理占用主要在第 170、186、214 轮上升，末 20 轮首尾均为 46.10 MiB。与原型类似，进程物理占用和 RSS 的变化方向相反，原因未确定。

复验使用 [iOS E2E](../../e2e/README.md) 的默认套件、`--suite locate` 和 `--suite swipe --test SwiftUI`。按每条用例最后一次实际执行的结果汇总，两版各通过 40 项。设备侧完整响应、性能驱动和核验脚本保存在实施工作树的 `artifacts/swiftui-attributegraph-acceptance.zip`。
