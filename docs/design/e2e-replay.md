# 框架原始样本与 E2E 回放设计

**设计已确认，按模块迁移。** 目标是让已覆盖的解析、查询和输出改动在主机上完成验证，普通 PR 无需为这些改动启动模拟器。涉及平台访问与真实交互时，按影响范围执行设备测试。正式发布前执行完整设备回归，不安排每周或其他周期回归。

[ADR 0025](../adr/0025-framework-sample-replay.md) 记录取舍。[系统架构](../architecture.md)与[开发指南](../development.md#ci-检查范围)描述现状。以下是迁移目标，不能据此直接删减现有验收。

## 实施进度与下一步

**已按五个阶段迁移首批可独立验证的规则。** 旧 P1 的五个试验文件已移除，保留原有协议与异常单测。历史 SDK 响应仅供研究。iOS 快照和两端的系统日志使用原始输入回放。Android View、Compose、Flutter 控件以及 Eval 的确定性规则在主机上直接测试。

### iOS 快照

按[开发指南](../development.md#ios-快照回放)运行[九份独立样本](../../sdk/ios/Tests/SnapshotReplay/samples.json)。iOS 18.5、26.0.1、26.5 各 11 帧，共 33 帧，均已同源比对。采集使用 Xcode 27.3，CI 的 Xcode 另行验证。

| 场景 | 离线证据 | 保留在设备上的验证 |
|---|---|---|
| `gestures` | 每份 217 个 SwiftUI 节点、9 个手势绑定。三版整树节点数依次为 249、226、226。已复现 [18.5 的历史误判](#应当能证明什么) | 私有 API、真实类型转换、手势竞争、13 条触摸记录以及自定义 `gesture` 的实际分发 |
| [swiftui](../../demos/ios/Sources/Host/SwiftUISample.swift) | 每版 7 次查询，整树分别为 72、112、112 个节点。[共用断言](../../e2e/ios/swiftui.ts)检查正文、标签、重复文本、禁用继承、引用与顺序。18.5 先枚举标题，两版 26.x 先枚举启用的按钮。用屏幕位置核对禁用按钮在上方，搜索保留各版遍历顺序 | 端口占用、连接代次、旧进程引用失效、弱属性真实判活、控件重建和按引用操作 |
| [layout](../../demos/ios/Sources/Host/SwiftUILayout.swift) | [共用断言](../../e2e/ios/layout.ts)检查初始、滚动和旋转缩放三态。18.5 节点数 245 → 345 → 345，两个 26.x 均为 271 → 381 → 381。两个滚动容器分别移动 198、480 pt。可见行从 0–4 变为 10–14，变换后 `Save` 解除完全遮挡 | SwiftUI 与 UIKit 的真实挂载和命中、滚动位移、[独立截图色块](../../e2e/ios/layout.e2e.ts)及设备端局部查询 |
| 窗口筛选 | [单测](../../sdk/ios/Tests/SnapshotReplay/Checks.swift)覆盖不可见窗口、同层顺序、无业务窗口的编辑浮窗、多前台场景、旧式委托和非活跃应用。恢复 [1f4b4f9d](https://github.com/MimicHunterZ/MobileUse/commit/1f4b4f9d5848bfdf76d3e8cb003516a79ed7d94f) 前的非空判断后，浮窗独占场景会错误通过筛选 | 样本从已选中的窗口读取。这一规则单独手写输入。[Pages](../../e2e/ios/pages.e2e.ts) 继续实际隐藏、恢复窗口并核对引用 |

### 回放与分流边界

- [读取接口](../architecture/ui-snapshot.md#swiftui)统一 `Text` 的外层和嵌套转换。原先回放把 `Optional<Text>` 直接转为原生 `Text`，会漏掉 `Page heading`，已用 18.5 原始样本复现。主机根据 Demo 的资源清单和语言环境处理本地化键。遇到未包含的本地化资源、富文本或格式化器会报错。
- [有序回放](../../sdk/ios/Tests/SnapshotReplay/Replay.swift)复用宿主、控制器、元类型及弱属性的样本内身份。每次请求消耗一帧，刷新前和按引用校验时分开判活。截图、框架输入和当前 SDK 输出分别核验。探针只注入临时 Demo。手势样本仍使用原来的单帧文件。
- [差异断言](../../sdk/ios/Tests/SnapshotReplay/changes.mjs)把本轮全局查询的完整像素树交给当前 `describeChanges`，核对滚出、进入、字段清空、命中路径与遮挡。不模拟事件成功。实际操作回执、会话基线发布与断连仍按原有设备和时序测试验证。
- 对比分支 `c1d9a61c` 的[本地计划](../../scripts/ci-changes.ts)，单改 `snapshot/find.ts`、`snapshot/changes.ts` 或 `tree/tree-diff.ts` 时设备作业由 3 个降至 0 个。混入 `snapshot/snapshot-store.ts` 仍为 3 个。仅改文本格式化、手势规则或窗口筛选时为 0 个，混入 SwiftUI 运行时读取为 5 个。[门禁](../../scripts/ci-matrix.test.ts)要求主机回放独立通过。这些数据是路径试算，未测量远端耗时或长期节省比例。

### Android、Flutter 与公共模块

| 模块 | 主机验证 | 设备保留项 |
|---|---|---|
| [Android View](../architecture/ui-snapshot.md#view-与虚拟节点) | [JVM 测试](../../sdk/android/mobileuse-sdk/src/test/kotlin/io/github/mimichunterz/mobileuse/sdk/ViewSemanticsTest.kt)提供属性及动作编号，覆盖 API 26 提示、30 状态描述、36 三态勾选的分界，核对可编辑性、动作顺序、进度与滚动 | [无障碍代理](../../sdk/android/mobileuse-sdk/src/androidTest/kotlin/io/github/mimichunterz/mobileuse/sdk/A11yActionsTest.kt)、平台 API、虚拟节点、触摸和列表复用。测试 APK 单独指定 targetSdk 35，避免老目标版本弹窗在 API 37 上占用前台 |
| [Compose](../architecture/ui-snapshot.md#compose) | [直接构造未合并语义](../../sdk/android/mobileuse-compose/src/test/kotlin/io/github/mimichunterz/mobileuse/compose/ComposeSemanticsTest.kt)，核对正文、标签、角色、值、动作与拦截。回调只验证存在性 | 修饰符反射、布局放置、句柄失效、原生子树回挂和交互 |
| [Flutter](../architecture/flutter.md#3-dart-子树) | [Widget Test](../../sdk/flutter/mobileuse_flutter/test/catalog_test.dart)用框架实际生成的语义检验三态切换时的身份、只读、禁用、滑块和动作归属。保留两套 Material 包的测试 | 原生混排、isolate 与引擎切换、多宿主失败时的绑定、键盘和真实输入 |
| [Android 日志](../development.md#android-日志回放) | API 24、26、37 各一次退出后查询。设备原始输出经当前 Daemon 到真实 CLI，与采集当次输出逐字节相同。另用 API 37 的长标签原始帧验证 [7ce2245d](https://github.com/MimicHunterZ/MobileUse/commit/7ce2245d794f7a5d68c8290be489a8716172033a) 修复前的解码器会抛错，当前代码保留 4,067 字节标签和空正文 | 实时进程、冷启动、并发启动、日志流就绪、取消和资源回收 |
| [iOS 日志](../development.md#ios-日志回放) | 三版系统的两个 Bundle ID 在历史日志中共用相同映像路径和 UUID。由 RunningBoard 事件区分，每版四条业务日志与实时 CLI 输出逐字节相同。[d69338f2](https://github.com/MimicHunterZ/MobileUse/commit/d69338f276b1cc5475333c9196bee6b2d9e1c843) 前的代码用同一安装清单会漏查已卸载应用 | 实际 `simctl` 查询、换装、监听就绪、启动竞争、双终端与管道关闭 |
| Eval | [确定性单测](../../packages/mobileuse-daemon/src/eval/pending.test.ts)验证三种语言的嵌套注释、响应与取消同轮发生、通道同步关闭和迟到回复 | 真正附着 LLDB 或 VM、类加载、执行与取消副作用 |
| 输入 | [用本轮布局快照规划轨迹](../../sdk/ios/Tests/SnapshotReplay/input.mjs)，检查裁剪、坐标、变换、时间轴和并发触点 | 设备坐标量化、重新定位、实际分发、操作回执和应用回调 |

单改既有的四个轨迹规划文件之一，设备作业从 8 个降至 0 个。混入 Android 输入后端为 1 个，混入模拟器输入后端为 7 个。单改 `eval/comments.ts` 或 `eval/pending.ts` 从 3 个降至 0 个。新拆出的规则文件按[开发指南](../development.md#ci-检查范围)单独分流。未从设备套件中删除这些断言。

**验证范围。** 本地 Android 使用 API 24、26、37，各通过 53 项 instrumentation、17 项快照和 9 项日志测试。Flutter 3.47.6 和 3.50.3 已跑主机测试，另在 API 37 验证了 `groups`、`form`、`capabilities`。CI 对应的 API 35、Flutter 3.35.0 及 Xcode 26.0.1 仍需在对应环境核对。iOS 原生输入控件、任意多宿主、动态无障碍元素和触摸仍走设备。本地 CoreSimulator 1215.3 未通过 Indigo 输入检查，离线结果不计为触摸成功。

后续按实际兼容问题增补原始输入。优先观察未迁移的私有读取与真实交互，复核远端作业选择与耗时，再决定下一批要隔离的规则。完整设备验收沿用[发布前要求](#ci-与正式发布)。

## 什么值得录制

判断单位是一条断言。一个手势场景可以同时包含“识别了高优先级手势”和“父视图实际收到一次点击”。前者可在回放中证明，后者需要设备上的应用回调。同一个用例中两条断言可以有不同的触发条件。

| 需要证明的事实 | 优先使用 | 例子 |
|---|---|---|
| 已知输入下的确定性规则 | 手写单测，直接调用生产代码 | 坐标换算、树遍历、参数校验、构造字段清空与兄弟重排 |
| 平台真实输入的形态、版本差异和多层协作 | [场景回放](../../GLOSSARY.md#场景验证) | 不同版本的 SwiftUI 手势包装、混排挂载和动作投影 |
| 平台目前仍能提供这些输入，或操作确实产生了副作用 | 定向设备验收 | 私有符号与真实类型转换、弱引用判活、点击次数、滚动位移 |

**只选有代表性的场景，每个入选场景完整录制。** 一个版本的一份样本可以有多个连续状态。保留解释这段场景所需的页面、宿主、修饰器、布局、挂载、状态和对象关系。避免只摘取当前规则恰好读取的几个字段。无需为每个单测留一份设备数据。

## 数据边界与执行方式

SDK 的平台访问层只提供平台事实。类型名如何解释、版本差异如何处理、字段如何选择、手势如何组合、节点与动作如何生成，交给实时和离线共用的生产代码。正常采集直接读取运行时对象，避免为回放在产品路径上强制序列化或复制整个对象图。

各平台独立设计读取接口和样本结构。Swift 可描述 Optional 和包装类型，Kotlin 可描述 View 与 Compose 语义，Dart 可描述 Element、挂载与引擎关系。共用元信息、完整性语义和测试执行约定。测试数据格式独立于公开 RPC 协议，避免为样本给生产 SDK 增加接口、兼容分支或常驻服务。

```mermaid
sequenceDiagram
    participant C as 真实 CLI
    participant D as 真实 Daemon
    participant S as 主机 SDK 回放进程
    participant R as 离线读取接口
    Note over D,S: 测试提供受控设备发现，隔离会话和临时目录
    S->>D: session.hello
    D-->>S: session.welcome
    C->>D: 选择应用并持锁查询完整树
    D->>S: ui.getTree
    S->>R: 读取目标版本的对象和属性
    R-->>S: 返回该场景本帧的观测
    S->>S: 当前 SDK 解析、建立节点、编码
    S-->>D: 通过现有 RPC 返回本轮结果
    D->>D: 校验、转换坐标、分配引用、保存快照
    D-->>C: 返回查询结果
    Note over C: 测试核对退出码和标准输出
```

主机上按需启动测试进程。完整链路只替换设备发现及平台读取，使用真实 CLI 和守护进程、当前 SDK 的处理与编解码、[会话握手](../architecture.md#建立与断开)、锁和 RPC。禁止直接返回预先录好的 SDK 响应。单测可跳过进程直接调用共用解析逻辑。全链路结束时释放锁、连接、进程与临时文件。

**一份持久化输入，多处独立断言。** 同一次运行可同时检查 SDK 的节点语义、Daemon 的引用与坐标、CLI 的用户可见字段。预期写成由 Demo 或独立观测支持的断言。SDK 消息、像素树、快照文件和终端输出均是当次产物，不作为下一次回放输入或整份标准答案。

### 字段缺失与录制不完整

“完整”以对象在指定读取接口下暴露的内容为界。区分字段名列表的完整性和字段值能否读取。保留有序子项、原始字段名、类型、包装层次与可选值状态。对象引用使用样本内的关系表示，支持共享、循环和跨帧同一性，不保存可解引用的进程地址。

| 录制事实 | 读取结果 |
|---|---|
| 已记录字段及其值 | 返回原始观测，包括零、`false`、空串和有序集合 |
| 字段存在，值为 `nil` | 保留字段存在与可选值为空两件事 |
| 已完整枚举该对象，找不到该字段 | 返回确定的字段缺失 |
| 枚举中断、值被截断或未记录、无法确定子项顺序 | 访问缺失范围时使测试失败，指出场景、版本、帧、对象、路径与原因 |
| 平台本身返回了明确的读取错误 | 如实重放该错误，让生产逻辑处理并核对失败结果 |

例如，完整的修饰器字段列表中只有 `name` 和 `modifier`。`name` 值为 `nil`，`modifier` 的子项因深度限制未录完。此时可以判断同级 `priority` 字段缺失，不能断言 `modifier.content` 缺失。枚举整个不完整的子项列表同样需要失败。如果解析器从未读取某个闭包的内部状态，缺少这部分数据不影响回放。测试必须能发现未满足的读取请求，即使生产逻辑捕获错误后返回了 `nil`、`unknown` 或空结果。

### 录制、入库与更新

- 在已有 Demo 所在进程内按需一次性采样。临时探针或测试目录的小工具即可。每个场景、状态序列、系统和框架版本的样本独立可用，无损压缩，随对应模块的测试提交 Git。无需从外部服务下载输入或依赖前一版本样本。
- 记录场景 ID、宿主、系统实际版本与构建号、框架与工具链版本、采集代码提交、采集位置、样本格式版本、屏幕尺度与方向、步骤和完整性。对原始样本内容登记校验值并说明计算范围。校验值只能发现字节变化，不能证明录制位置正确。
- 仅使用可公开的 Demo 数据。避免引入用户内容、密钥及机器路径。若脱敏会改变语义，换用受控场景重采。对旧归档先核查采集源码、版本、读取入口、处理历史和独立证据，无法确认就重采。禁止从 `review.html`、已归一化的快照或已解析节点反推输入。
- 新增目标版本或场景、Demo 改动影响语义、新规则读取未观测的信息、发现新的真实兼容问题时，按需增补或重采。普通重构不刷新样本。采集位置或格式变化时复核旧样本仍能表达的事实，不以新版本数据补写旧版本。
- 只在首次录制或更新时做[同源对照](#模块验收)。分别审查输入与预期的变更原因。禁止根据当前输出自动刷新预期、静默跳过版本或把重录当作修复。

## SwiftUI 手势试点

选用 [`gestures` 完整页面](../../demos/ios/Sources/Host/Interactions.swift)和[现有目录验收](../../e2e/ios/catalog.e2e.ts)。覆盖 iOS 18.5、CI 的 26.0.x 和本地 26.5。按实际运行时记录补丁号，历史 CI 使用过 26.0.1。26.5 不能代替 26.0.x。优先复用已有 CI 环境补采缺失版本。试点版本不改变项目支持范围。

[开发指南](../development.md#ios-快照回放)说明离线运行、按需采集与版本核对。[真实设备用例](../../e2e/ios/catalog.e2e.ts)继续执行触摸并检查回调。测试探针只注入临时构建的 Demo。首次比对从同一次观测分出实时与回放两条路径，避免用两次独立启动产生的动态状态做直接比较。

### 读取与解析的切分点

| 位置 | 实施时要保留的边界 |
|---|---|
| [SwiftUIAttributeGraph](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIAttributeGraph.swift) 的 `SwiftUIGraphReading` 和 `load` | 从运行时获得类型、主值、附加值与有序子项。这里已有过滤、布局解包和弱属性复核。若要验证其中的规则，需在相应筛选或转换之前采样 |
| [SwiftUIProvider](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIProvider.swift) 的 `graph.capture` 到 `SwiftUIParser.parse` | 先在此追踪真实读取。记录含 `Any.Type`、`Any` 和对象关系，不能将整个 `SwiftUIRecord` 当作可跨版本复原的 JSON |
| [SwiftUIParser](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIParser.swift) 的 `extractFields`、`read` | 保存反射可见的原始字段和顺序。由共用代码选择 `gesture`、`action` 等字段、判断按钮归属、关联宿主与布局。禁止只录筛选后的 `NodeFields` |
| [SwiftUIInteractions](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIInteractions.swift) 的 `gestureBinding`、`gestureTree` 与[动作推导](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIGestureRules.swift) | 记录实际类型名、`gestureMask.rawValue`、包装路径、组合子项及参数。用目标系统版本判断分支。手势优先级、手势树与动作列表由当前代码推导 |

主机的 `#available` 不能代表样本中的 iOS。实时路径从平台获取版本，回放路径从样本获取版本，两者传给同一判断逻辑。[平台读取](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIRuntime.swift)在模拟器中使用真实类型转换。[主机测试](../../sdk/ios/Tests/SnapshotReplay/build.sh)编译同一套 Swift 源码，以测试侧的运行时读取替换平台依赖。[优先级与动作规则](../../sdk/ios/Sources/MobileUseUIKit/SwiftUIGestureRules.swift)不依赖 UIKit。只跑 [SwiftPM](../../Package.swift) 主机测试不会执行完整回放。

反射只说明通过该接口能看到什么。保存闭包的存在性与可观察类型，无法据此执行原闭包。类型名不能证明真实的 `as? TapGesture` 转换或私有符号仍有效。保留目标系统上的读取和转换验证。对于[类型擦除后无法辨认的手势](../research/tree-output.md#swiftui-运行时类型与独立输入)，即使设备回调证明双击生效，也不能将“双击”写回输入供解析器读取。

### 应当能证明什么

从真实 CLI 入口调用 `mobileuse tree --full --format json --app "$BUNDLE" --lock "$LOCK"`，在标准输出的 `data.tree` 中按标识定位子树。分别核对 SDK 解析、Daemon 单位与引用转换、CLI 输出字段和子项顺序。只检查 `snapshotPath` 指向的文件无法证明 CLI 实际输出了字段。

按 [Demo 声明](../../demos/ios/Sources/Host/Interactions.swift)写预期，复用[手势结构断言](../../e2e/ios/gestures.ts)。当前[设备交互](../../e2e/ios/interactions.ts)与[目录场景](../../e2e/ios/catalog.ts)核对 13 条触摸记录，另有[按引用点击测试](../../e2e/ios/swiftui-tap.e2e.ts)。迁移时逐条区分结构与行为，不能用录制的旧回调代替真实操作。

| Demo 标识 | 离线断言示例 | 仍由设备证明 |
|---|---|---|
| `priority` | 父子均为单击，掩码均为 3，优先级依次为 `high`、`default` | 实际回调为“父优先” |
| `simultaneous` | 父子优先级依次为 `simultaneous`、`default`。同一系统可出现多种修饰器 | “子点击”和“父同时”均触发，核对次数 |
| `exclusive`、`press`、`drag` | 互斥子项顺序、双击与单击次数、长按 400 ms、拖动距离由点换算到像素 | 不同操作时长、手势竞争与实际接收者 |
| `sequence`、`scroll-drag` | 先长按 350 ms 再拖动的顺序、12 pt 阈值、同时手势与滚动能力 | 短拖无回调、长按拖动、横拖、纵拖和真实位移 |

**历史回归。** [修复提交 `2e8ce05f`](https://github.com/MimicHunterZ/MobileUse/commit/2e8ce05f20d0fe929c49a6e4070c37bd549f1df5)移除了通过 `name` 字段判断默认优先级的旧逻辑。iOS 18.5 上曾观测到 `AddGestureModifier` 含 `name` 且值为 `nil`，经 `Any` 包装后与字段缺失有区别。本次 18.5 样本已核实该形态。在隔离副本中恢复修复前的优先级判断，`priority` 的父手势仍为 `high`，子手势从 `default` 错判为 `unknown`，触发目录断言。恢复当前规则后，同一份样本通过。iOS 26 则要核对实际组合器的类型名。不能把未经核实的旧系统字段形态写成预期。

建立该回归用例时，临时恢复旧判断，确认目标断言因优先级误判而失败，再恢复当前实现，使用同一输入通过。若旧实现已无法编译，在隔离环境临时注入等价错误，注明这是行为复现。编译失败或样本读取失败不算复现。只做一次，日常 CI 只运行当前生产代码，无需旧 SDK、长期错误分支或持续变异任务。

## 模块验收

每个模块在缩减设备检查前，对照下表逐项验收。SwiftUI 试点需要三组目标系统的证据。未覆盖的行为保持原有设备路径。

| 检查 | 通过条件 |
|---|---|
| 来源与完整性 | 能追溯版本和录制点。已确认缺失、显式空值和未录制三种情况可区分。损坏、缺样本或访问未录制信息时，测试明确失败 |
| 同源对照 | 同一次真实观测走实时读取和序列化后离线读取。比较节点语义、顺序、关系、动作及最终结果，两路均符合独立预期。可归一化无语义的路径、请求 ID 等，不得抹掉身份变化、父子关系、顺序或单位 |
| 语义回归 | 已知故障在建立用例时得到一次有效的失败与修复对照。分层断言能区分读取、SDK 规则、传输、守护进程与 CLI 输出错误 |
| 离线链路 | 在没有在线设备的环境运行真实入口，确认命中指定场景和版本，未启动设备、安装 Demo 或读取旧的下游结果。请求顺序和次数可核对，未消费的步骤和多余请求均可发现 |
| 设备保留项 | 明确列出真实 API、生命周期与行为检查及其触发路径。点击核对独立回调、接收者和次数，不能只检查 `sent` |
| CI 分流 | 对照变更前后计划，纯规则改动选中离线测试且无设备作业。平台访问、混合改动和未知路径仍有对应设备覆盖，回放结果不能充当设备执行凭证 |

跨帧场景使用同一会话的有序观测。保留局部身份、复用或销毁、时序与连接代次，不按同名文本拼接对象。可沿用旧试验的业务断言，例如计数 0 → 1 → 2，或 `Draft` 关闭 → `Edited` 开启 → `Draft` 关闭，但需从合格原始样本重新生成本次输入。核对[差异基线](../architecture/live-node-queries.md)，全局结果成功发送后才推进，`find` 和子树查询不推进，迟到响应不得覆盖新基线。中途失败不发布半成品，观测失败不重复已发动作。

## CI 与正式发布

以下规则在对应模块通过验收后启用。普通 PR 对所有改动取并集，重命名检查新旧路径。不能只凭目录或扩展名将同时访问平台的文件标记为纯逻辑。

| 改动 | 所需检查 |
|---|---|
| 纯算法、解析规则、CLI 输出、查询和差异 | 相关单测与场景回放。已迁移的纯路径无需启动设备 |
| 新增或更新样本 | 首次或更新时提供真实观测与同源对照证据。普通检出从 Git 取得压缩输入，样本变更必须选中其消费者 |
| 平台访问、反射、类型转换、绑定和生命周期 | 离线验证加受影响版本的采集与集成验证 |
| 真实输入后端 | 离线验证加受影响平台的真实输入、回调与副作用验证 |
| 协议、重大跨模块改动 | 生产编解码、相关主机构建、离线链路与相关平台设备集成验证 |
| 未迁移、影响范围未知或无法可靠比较 | 保留或扩大相应设备检查。不确定性不能导致跳过验证 |

实施时同时检查[路径规则](../../scripts/ci-e2e.ts)、[主机检查](../../scripts/ci-changes.ts)、[设备矩阵](../../scripts/ci-matrix.ts)和[结果校验](../../scripts/ci-evidence.ts)。测试单路径、混合路径、移动、删除、未知变更、版本和工作流变更。保留 `CI result` 对提交、实际运行时、必跑作业与用例集合的校验，新增必跑作业同步纳入 [`result.needs`](../../.github/workflows/ci.yml)。样本缺失或回放失败不能用设备绿灯抵消。分别衡量设备作业数、启动次数、执行器耗时和总等待时间，避免用减少的断言数承诺节省比例。

**完整设备回归仅在正式发布前执行。** 不新增定时触发器。新版本采样、平台变更和疑难故障仍可按需执行定向设备验证。当前 [`Full CI`](../development.md#ci-检查范围) 是基础矩阵加额外命中项，手动触发、版本变更或该名称本身均不能证明设备套件全部执行。

发布验收以[待打标签的提交](../release.md#等待-ci-并正式发布)为准。实施发布检查时，从[套件清单](../../e2e/suites.ts)和[设备验收入口](../../e2e/README.md)展开适用宿主与版本，核对预期与实际通过集合。包括 Android 原生与 instrumentation、iOS 原生、Flutter 双宿主，以及 [ARM64 Android、双 iPhone 和跨端隔离等专项](../../e2e/README.md#专项验收)。无设备资源的项目明确保留为待验，不能把手动清单当通过记录或拼接不同提交的结果。候选包的[分发验收](../../e2e/distribution/README.md)单独核对。

## 推广顺序

| 顺序 | 优先离线验证 | 保留真实环境验证 |
|---|---|---|
| 1. SwiftUI 手势 | 上述 `gestures` 试点，从原始读取贯穿 CLI | AttributeGraph、真实类型转换、触摸回调与滚动 |
| 2. SwiftUI 其余能力和 UIKit | 文本、布局、挂载、窗口筛选。仅有 `UITextEffectsWindow` 时不能据此认定业务窗口在前台 | 弱属性、实例替换、实际窗口与编辑浮窗 |
| 3. Android View 和 Compose | 用 JVM 运行属性、无障碍、语义、顺序和动作规则 | 真实 View、虚拟节点、列表复用和跨宿主挂载 |
| 4. Flutter | 优先用 Widget Test 构造场景，按需补充框架原始样本。保留 isolate、engine、mount 关系 | 原生混排、引擎切换、真实输入和中途失败后绑定一致性 |
| 5. Logs、Eval、输入及其他模块 | 系统工具原始输出、解析规则、真实编译产物、可控时序和轨迹算法 | 冷启动日志归属、LLDB 或 VM 附着、类加载、取消副作用及真实分发 |

后续模块沿用同一判断原则。编译器兼容性应尽量在主机上用真实工具链验证。取消、断连、超时和迟到结果优先用受控事件验证，不靠固定休眠复刻竞态。执行结果未知的 Eval 不能自动重试。实际进程、操作系统或业务回调才能证明的事实仍走设备。
