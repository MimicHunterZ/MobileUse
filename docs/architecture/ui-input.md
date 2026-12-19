# UI 操作架构

[ADR 0013](../adr/0013-snapshot-target-resolution.md) 确定按引用操作从当前完整快照定位，`mused` 统一选点，设备后端负责发送。Android 和 iOS 模拟器已支持按坐标或引用[点击](../commands/tap.md)、[双击](../commands/doubletap.md)、[长按](../commands/longpress.md)、[滑动](../commands/swipe.md)和[拖动](../commands/drag.md)，也支持[设备按键](../commands/key.md)。操作不刷新快照。其他手势和可选接收观测尚未接入。命令见 [CLI](../cli.md#基础-ui-操作设计)，实施顺序见 [#39](https://github.com/MimicHunterZ/MobileUse/issues/39)。

## Android 实现

### Android 坐标点击

[InputRouter](../../packages/mused/src/input/input-router.ts) 在设备队列中读取目标和屏幕信息，给出一个操作计划。[设备调度](../../packages/mused/src/input/input-dispatch.ts) 将计划提交给设备后端。CLI 从命令开始计算绝对截止时间，排队、发现和发送共用这份预算。超时后只给 RPC 留出回传错误的时间。出队时复核原锁，提交前检查取消状态。已交给 adb 的点击等待子进程结束或超时清理，调用方断开后也不重放。

[AdbInput](../../packages/mused/src/input/adb-input.ts) 使用设备发现时的 adb transport ID，旧版 adb 未报告时按设备序列号寻址。准备前后读取默认显示屏当前方向的视口。指定应用时只扫描此设备，按已连接应用解析唯一目标，核对焦点窗口的显示屏、包名和进程。提交前检查连接与屏幕是否变化，并对 adb 实际使用的单精度坐标检查边界。整个过程无需 `ui.getTree`，也不访问快照存储。

### Android 引用点击

[MusedServer](../../packages/mused/src/server.ts) 将 [SnapshotResolver](../../packages/mused/src/input/snapshot-resolver.ts) 作为 [TargetResolver](../../packages/mused/src/input/target-resolver.ts) 注入 `InputRouter`。路由在设备队列中确定唯一应用，传入应用会话、原引用与取消信号。定位和选点使用节点边界、有效裁剪、路径及遮挡证据，不按 `origin` 或设备平台筛选节点。定位器返回屏幕参数、统一的 `TargetGeometry`、回执所需的 `snapshotId` 和提交前的有效性检查。路由保留用户传入的引用，显式坐标跳过定位器。

[快照模块](ui-snapshot.md#6-引用与快照生命周期)核对连接和编号所属代次，解析目标节点、父节点与窗口根。`SnapshotResolver` 根据裁剪、遮挡与独立子动作确定需要查找的关联节点，再计算目标几何。完整刷新或断连后，原定位结果的 `isCurrent()` 返回 `false`，路由在提交前以 `STALE_REF` 停止。展示用的 `snapshotId` 不参与代次比较。

[选点逻辑](../../packages/mused/src/input/tap-point.ts) 复用基线 `760fb6c` 的触摸区域规则，落点按[选点和坐标](#选点和坐标)确定。矩形采用左闭右开的整数像素范围，直线和二次、三次贝塞尔曲线按扫描线计算内部区间，保留奇偶或非零填充规则。后端先量化坐标，选点逻辑复核量化后的点仍在区域内。曲线按纵坐标极值拆分为单调段，各段按下端点包含、上端点排除的数值区间计算交点。只剩单行区间时，优先选择能容纳较大正方形的内部点，避免最长单行贴近曲线边界。

设备后端从 `dumpsys window -a` 读取焦点和键盘触摸区域，从 `dumpsys input` 读取默认屏的系统栏触摸区域。准备期间键盘或系统栏区域变化时停止发送。选点不关联目标进程的实时输入窗口，也不使用快照中其他窗口的遮挡编号。其他窗口的覆盖不参与扣除和避让，上层模态窗口也不阻断发送，点击由发送时实际位于上层的窗口接收。跨窗口遮挡与模态识别暂不处理，候选方案见[讨论草案 #58](https://github.com/MimicHunterZ/MobileUse/issues/58)。窗口内的布局使用采集时的记录。Android 和 iOS 的 `ui` 模块只提供 `getTree`。

## iOS 引用点击

[UIKit 采集](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift)在唯一可见前台场景中按窗口层级遍历。多个活动场景同时有可见窗口时，完整采集返回 `AMBIGUOUS`。节点和无障碍元素的容器坐标只转换一次，窗口原点用于描述位置。部分裁剪保留有效矩形，非轴对齐的控件和裁剪祖先保留屏幕路径。所有以 pt 上报的节点按左闭右开的范围将矩形两端分别向上取整，保留落在亚像素窄边内的整数坐标。仅有同窗口矩形局部遮挡时，优先从 `hitTest` 记录的剩余区域选点。涉及路径或其他窗口时，按遮挡者所属窗口筛选命中分区，与对应路径求交。遮挡排空所有候选点后仍按原有效区域点击一次。操作时复用 Android 的快照定位与选点，宿主无需保存控件句柄或响应新的定位请求。

SwiftUI 在当前宿主采集期间解析[挂载与布局](ui-snapshot.md#swiftui)。无法唯一关联时保留原生层级，已有独立几何的引用仍可使用。按钮按手势绑定位置与视口的交集选点，文字可用独立绘制范围。同窗口的 SwiftUI 遮挡通过 `byId` 定位上层节点，复用目标的路径与裁剪计算。手势优先级不指定业务接收者。

模拟器 Debug SDK 监听 UIKit 键盘位置和隐藏通知，握手后按连接推送最近的键盘区域。该事件独立于只读 UI 模块。引用点击只使用与当前屏幕尺寸和方向相符的区域，按屏幕比例换算成 px。准备前后区域发生变化时停止发送。没有有效通知时不推算键盘位置。窗口内的控件位置仍以冻结快照为准。

## 1. 进程与职责

```mermaid
flowchart TB
    P["各框架 Provider"] -->|"采集时提供几何事实"| SDK["宿主 SDK 合并子树"]
    SDK -->|"完整采集"| S
    C["muse CLI"] --> Q
    subgraph D["开发机 · mused"]
        S["SnapshotStore 与 RefSpace"] --> R["SnapshotResolver"]
        Q["输入执行与动作路由"] -->|"按引用"| T["TargetResolver"]
        T -->|"当前实现"| R
        R -->|"目标几何 · 屏幕 px"| G["统一选点与轨迹计算"]
        Q -->|"设备约束"| G
        G --> V["提交前复核"]
        Q -->|"显式坐标"| G
        V --> B["设备输入后端"]
    end
    B -->|"adb 或模拟器 HID"| OS["系统输入分发"]
    OS --> A["App 窗口与控件"]
    A -.->|"可选接收证据"| SDK
```

- **CLI** 只表达动作、目标和参数。搜索与筛选留给 `find`。没有框架专用参数，也不增加实时定位开关。
- **SDK** 在采集时处理框架局部布局、混排挂载与窗口坐标，提供几何事实。沿用[构建接入边界](../adr/0004-build-only-integration.md)和 [SDK 合并子树](../adr/0005-sdk-subtree-assembly.md)。无需业务入口改造、替换 Binding 或为基础点击保留跨请求对象句柄。
- **定位**回答引用对应哪份记录、有哪些几何证据。当前仅接入快照定位。[草案 #57](https://github.com/MimicHunterZ/MobileUse/issues/57) 中的实时定位若接入同一接口，需返回屏幕 px 几何并提供有效性检查。原 Android 实现及对应提交已记录在该草案中。
- **选点**由 `mused` 按本次动作统一计算。点击、双击、长按、拖动和按节点滑动共享几何输入，保留各自动作的时长、起点及轨迹约束。只读采集不为每个节点预先计算点击位置。
- **执行**由 [输入执行模块](../../packages/mused/src/input/input-execution.ts) 管理设备队列、截止时间和发送状态。调用方可以先收到释放状态未知的回执，但即使设备已换锁，下一次输入也必须等后端结束。可能已发送的输入不得重放。执行不依赖 UI 快照，只监听本次动作指定的会话。
- **手势准备**在路由内复核 App、快照和设备约束，生成一份操作计划并保留回执所需的引用。不负责提交或组装回执。
- **调度**将计划交给设备后端，按计划和后端返回的发送方式组装成功回执。后端接收已量化的明确动作，不解析引用或框架对象；各自负责能力探测、发送时序和释放。发送不代表 App 收到。
- **扩展**：新增手势按需要声明轨迹和时序，复用定位与执行；后端无法执行时在提交前拒绝。按键不经过触摸几何，HOME 造成的会话结束不触发重发。未来接入的可选观测在准备后、发送前布置，单独报告证据，不改变轨迹或发送次数。

## 2. 一次按引用操作

下图以单次点击为例。[双击](#双击)也只提交一次手势。

```mermaid
sequenceDiagram
    participant C as muse
    participant D as mused
    participant R as TargetResolver
    participant S as SnapshotStore
    participant B as 设备后端
    participant A as 目标应用
    C->>D: 动作、引用与锁
    D->>D: 入队续期，出队复核原锁并确认唯一 App 会话
    D->>R: 应用会话、引用与取消信号
    R->>S: 按连接与引用校验当前快照
    S-->>R: 完整快照
    R-->>D: 几何、屏幕参数、回执标识与有效性检查
    D->>B: 核对屏幕、前台窗口与系统占用
    B-->>D: 当前设备约束
    D->>D: 计算落点或轨迹
    opt 支持且开启观测
        D->>A: 关联本次输入
    end
    D->>D: 复核取消状态、连接、定位结果、设备约束与截止时间
    alt 解析或复核失败
        D-->>C: 未发送，清理本次准备
    else 允许发送
        D->>B: 提交一次输入
        par 设备回执
            B-->>D: 发送状态
        and 系统分发
            B->>A: 系统路由触摸
            opt 已开启观测
                A-->>D: 接收证据或缺失原因
            end
        end
        D-->>C: 原目标、实际位置、发送状态与可用证据
    end
```

设备队列覆盖准备、发送和清理。[设备锁](../architecture.md#4-设备锁与命令调度)自然到期不打断执行。异步发现后及提交前复核连接、取消状态和总截止时间。提交前仍须绑定同一快照。应用事件与设备回执可以乱序到达。无观测时，按引用动作不向应用请求读树、对象查找或命中测试。

显式坐标保留原位置，省略目标的滑动按屏幕确定轨迹，按键直接走设备路径。这些操作只要求设备锁。若指定 App 或使用引用，解析应用后和提交前都要核对同一连接的前台状态，后台返回 `APP_NOT_FOREGROUND`。无应用关联时只报告设备发送结果。

## 3. 冻结记录和引用解析

[SnapshotStore](../../packages/mused/src/snapshot/snapshot-store.ts) 和 [RefSpace](../../packages/mused/src/snapshot/ref-space.ts) 按[当前快照](ui-snapshot.md#6-引用与快照生命周期)解释编号。限定设备、进程、连接、快照代次和唯一节点，不能只凭展示用的 `snapshotId`。从压缩前的整棵树读取目标、窗口根、关联遮挡者和相关子动作，避免子树视图丢掉上层兄弟。文件只供查阅。

[设备验收](ui-snapshot.md#7-设备验收)检查完整快照中节点和页面编号的唯一性，以及页面根和遮挡者引用的有效性。为保留可查阅的界面信息，`mused` 发布快照前不做全树引用完整性检查。按引用输入时，[快照模块](../../packages/mused/src/snapshot/snapshot-nodes.ts)只核对目标和本次操作依赖的编号。取舍见 [#38](https://github.com/MimicHunterZ/MobileUse/issues/38#issuecomment-7830434226)。

| 场景 | 行为 |
|---|---|
| 无当前快照、旧代次或换连接 | `STALE_REF`。输入不触发首次采集或补采。 |
| 当前编号不存在、引用指向页面 | 分别返回 `NOT_FOUND`、`INVALID_ARGS`。 |
| 操作依赖的编号冲突或证据自相矛盾 | `PROTOCOL_MISMATCH`。只拦截受影响的操作，其他引用仍可使用。 |
| 连续使用同一份快照 | 布局依据保持冻结，设备约束逐次复核。页面变化可能使原位置对应其他内容。禁止按文字、路径或相似位置改绑。 |
| 需要新位置 | 主动完整执行 `muse tree`，用新引用继续。已有快照时，`find`、`tree @ref` 都只读旧记录。 |
| 刷新、断连、重启 | 沿用[引用与文件](../commands/tree.md#2-引用与文件)。输入本身无论成功、失败或超时都不清空快照。 |

例如菜单展开后，按钮从 y=500 移到 y=800。没有重采时仍依据 y=500 附近的快照区域。前台、方向和键盘都没变，也可能误点。单控件身份留给 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。`diff` 的比较基线、是否发布新几何和引用继承尚未决定。

### 快照几何证据

[协议](../../protocol/schema/ui.ts)按需携带几何扩展。采集时只记录几何事实，当前不为全树预计算点击位置。

| 依据 | 用途与边界 |
|---|---|
| `bounds`、`screen`、完整树层级 | 给出采集时的范围和坐标系。矩形可能是未裁剪边界或变换后的外接框。父子关系不自动表示裁剪，树顺序也不必然等于触摸顺序。 |
| `visibility`、`actions`、`state` | 识别隐藏、视口外、中心遮挡提示和独立子动作。单个 `blocked.byId` 无法恢复全部遮挡区域，未声明点击不排除纯手势。 |
| `ext.occlusion`、`ext.hitPath` | 复用已验证的裁剪、剩余矩形、路径与填充规则。区分普通覆盖与系统限制。剩余矩形为空时须结合原因判断。 |
| [`ext.touch`、`ext.window`](../commands/tree.md#android-触摸区域) | Android View 与 Compose 在采集时保留矩形裁剪和相关遮挡编号，View 还提供路径裁剪标志，窗口根另记录窗口约束。额外的关联编号与 `blocked.byId` 一同解析，保留透明监听器和禁用控件。窗口根缺少 `ext.window` 时按默认屏、可触摸处理。 |

缺少可选扩展时按已有可信信息判断。普通独立矩形可以直接参与计算。空框、共享宿主、纯绘制占位或无法复核的裁剪不能仅靠外接框强行选点。缺少实时方法本身不构成错误。

## 4. 设备后端与框架扩展

Android 复用 adb。iOS 模拟器输入由 [SimulatorInput](../../packages/mused/src/input/simulator-input.ts) 按 UDID 启动并复用[原生辅助程序](../../packages/mused/native/indigo.m)。模拟器从设备列表消失或守护进程停止时关闭对应进程。连接中断后，下一条命令重新建立连接。运行时无需 idb、其伴随服务或 Python。

CoreSimulator 是多套 Xcode 共享的系统组件。辅助程序从进程中提供 `SimDevice` 的框架读取 `CFBundleVersion`，按数字比较版本。根据 [idb 的传输选择依据](https://github.com/facebook/idb/blob/main/FBSimulatorControl/HID/SimulatorHIDTransportSelection.swift)，从 1155.4 起 Indigo 可能确认发送却丢弃触摸。仅当版本低于 1155.4 且当前 Xcode 的 SimulatorKit 提供所需的 Indigo 服务时才启用输入。版本缺失、达到该阈值或服务不可用时，在发送前返回 `UNSUPPORTED`。[DTUHID 接入与跨版本验证](https://github.com/MimicHunterZ/MobileUse/issues/59)单独跟踪。

坐标点击从主屏读取物理尺寸和当前界面方向，无需 SDK。CoreSimulator 的 `uiOrientation` 为 0 表示方向未知。此时辅助程序按需通过 `simctl spawn` 在指定模拟器中启动[方向查询程序](../../packages/mused/native/orientation.c)，通过管道复用同一进程。每次请求都重新读取 SpringBoard 的活动界面方向并转换为主屏的方向枚举。管道关闭后查询进程退出。若无法确认方向，停止发送。

指定 App 时仍扫描模拟器的 SDK 端口，按 UDID、包名和 PID 确认新会话归属，提交前复核连接。锁定设备上的连续输入无需逐次调用 `simctl list`。发现未登记的模拟器或目标设备没有应用连接时刷新设备列表。辅助程序在按下前检查启动时间、屏幕参数和截止时间，再将当前方向的全屏 px 转换为固定方向的归一化 HID 坐标。窗口偏移已包含在屏幕坐标内。辅助程序收到按下和抬起两次传输确认后才返回成功。可能已按下时不重试。

| 框架 | 采集与归一化责任 |
|---|---|
| Android View、无障碍虚拟节点 | 记录窗口、滚动、变换和有效裁剪，区分 Activity、Dialog、PopupWindow。保留透明拦截和穿透的差异。 |
| Compose、AndroidView | [按布局身份回挂原生子树](ui-snapshot.md#compose)，共享覆盖关系和屏幕几何，操作时不重新遍历语义树。 |
| UIKit、SwiftUI | 保留场景与窗口偏移，复用[遮挡与形状信息](ui-snapshot.md#ios-遮挡判断)。共享几何需有足够关联证据。 |
| Flutter 双宿主 | 采集时按引擎、视图、代次和挂载点合并，处理 DPR、窗口偏移与双向覆盖。不要求操作时保留 Dart 对象或调用 `hitTestInView`。 |

### 设备按键

[`key`](../commands/key.md) 复用设备队列和截止时间，跳过引用解析、屏幕方向查询和选点。指定应用时，两端共用前台检查，Android 另核对默认屏焦点窗口的包名和 PID。提交后只等待设备后端的按下和释放结果，HOME 使应用退到后台不影响回执。

Android 通过一次 `input keyevent` 发送，退格使用 `KEYCODE_DEL`。iOS 模拟器辅助程序在当前启动周期内按 SimulatorKit 可用的构造函数声明 HOME 和键盘能力，发送前复核启动时间。ENTER 和 DELETE 使用 Return 和 Backspace 的 HID usage。按下确认丢失时仍尝试抬起，禁止补发按下。

### 选点和坐标

1. SDK 将框架局部几何转换到屏幕空间，`mused` 在发布时[归一到截图 px](../../packages/mused/src/tree/tree-units.ts)，包括裁剪、剩余矩形和路径。偏移、方向和比例只换算一次，新增关联编号与节点一起全局化。
2. 比较快照与当前屏幕方向、尺寸等定位依据，变化导致坐标失效时停止发送并要求重新采集。把目标几何与快照中的裁剪、窗口限制及设备可核实的系统栏、键盘区域结合。操作期间这些约束变化时复核。应用内新弹窗和布局移动不从设备状态识别。
3. 保留 [ADR 0012](../adr/0012-reference-tap-occlusion.md) 的点击规则。扣除系统和窗口限制后，优先避开普通遮挡和[独立子动作](../adr/0006-control-capabilities.md)，按矩形短边、面积选择内部点。只有 1 px 露出也保留。同窗口普通控件全部覆盖时，在扣除普通覆盖前的有效区域取中心或合法内部点，不越过键盘或系统栏。保留孔洞、分离区域与路径，复核设备量化后的落点。滑动另查起止点与轨迹。
4. 混排按具体后代计算。例如 Flutter 只遮住原生挂载点中间的按钮时，分别用三个按钮的区域与遮挡证据求交。挂载点中心的 `blocked` 不能推及整棵子树。反向覆盖同理。
5. 视口外返回 `OFFSCREEN`。仅能确认系统或窗口限制排空有效区域时返回 `NOT_HITTABLE` 并解释依据。普通覆盖、单点落空、有限样本、静态提示和窄边都不足以证明这一点。几何不足返回 `UNSUPPORTED`。透明导航层或加载遮罩可能接收点击，见 [#56](https://github.com/MimicHunterZ/MobileUse/issues/56)。禁止真实输入试探或补发。

### 双击

`InputRouter` 只选点一次，将 `doubletap` 和间隔作为一个手势交给设备后端。Android 在同一次 adb shell 会话中执行两次 `input tap`，iOS 模拟器由 Indigo 辅助程序处理一条双击请求。两端从第一次抬起确认后开始计时，关闭标准输入可中断等待。

第二次按下前，Android 对限定应用复核焦点窗口的包名和 PID，iOS 模拟器核对启动时间与屏幕参数。后端通过原连接请求继续，`mused` 复核取消状态、设备、应用会话、前台、引用和截止时间。复核通过后才允许第二次按下。

两端在每次确认按下和抬起后立即报告一次点击。[双击状态机](../../packages/mused/src/input/doubletap.ts)校验两次确认与继续请求的顺序，允许第二次按下后将释放状态改为未知，收到第二次确认后恢复为已释放。后端单独报告命令的最终结果。中断或进程异常退出时，通用执行模块在[失败回执](../commands/doubletap.md)中保留已确认的进度。

### 滑动轨迹

[轨迹选择](../../packages/mused/src/input/swipe.ts)沿滑动方向合并相邻像素区间，在扣除窗口裁剪、系统栏和键盘后的连续区间内安排整段直线。比例按最长连续区间计算。普通遮挡和有独立动作的子项只影响起点偏好。按下后由系统分派整段手势，途中跨过其他子项也不再解析引用。

Android 一次提交整条 `input swipe`，中断后等待设备完成抬起。iOS 模拟器辅助程序按单调时钟计算直线插值，将每个位置按当前方向变换到 HID 坐标，中断时在最后发送的位置抬起。

滑动期间，辅助程序向 `mused` 报告已确认的触点和模拟器启动时间。若辅助程序意外退出且请求仍有预算，新进程核对启动时间后尝试在最后确认的 HID 坐标单独抬起。原请求仍返回 `DISCONNECTED` 和 `delivery=unknown`，只有收到抬起确认后才标记 `release=confirmed`。

### 拖动

`InputRouter` 在按下前从同一份完整快照解析两端引用，提交前复核两端的有效性。引用按点击规则选点，再按屏幕坐标计算[直线轨迹](../commands/drag.md#目标与轨迹)。设备后端在同一次触摸内控制起点等待、移动和终点停留。

Android 的 `input swipe` 无法独立控制两端等待。[adb 后端](../../packages/mused/src/input/adb-drag.ts)通过同一条 shell 连接传输并启动[短时辅助程序](../../packages/mused/native/MuseDrag.java)，收到就绪通知后复核屏幕、焦点、系统占用区、会话和引用，通过后才发送继续指令。辅助程序通过系统输入服务发送同一按下时间的触摸事件，标准输入关闭时停止等待并尝试抬起，shell 退出时清理临时文件。构建 `mused` 需要 JDK 17 以上和 Android SDK 平台、Build Tools（`ANDROID_HOME`）。发布包内含编译产物，使用时只需 adb。

iOS 模拟器复用滑动的中断和释放流程。拖动的最后一次移动按完整帧间隔发送，避免 SimulatorKit 合并相邻移动事件。终点确认后才开始计时。

### 长按与中断

点击、双击、长按、滑动和拖动共用设备队列、引用校验、选点和提交前检查。长按时长从设备按下开始计算。客户端取消、主动解锁、命令超时或绑定的 SDK 连接关闭时，尚未提交的请求停止发送。已提交的请求进入清理，设备队列等到后端结束才处理下一项。调用方可能先收到[释放状态未知的回执](../commands/longpress.md)。

Android 在最后一次屏幕检查中通过 `input help` 查询独立按下和抬起能力，完成后再复核取消状态、连接和截止时间。Android 10 的帮助将 `motionevent` 显示为 `event`，因此按支持的动作识别。支持时用 `input motionevent` 按下，等待读取超时或标准输入关闭后抬起。缺少该能力时由 `input swipe` 在同一位置完成整段按压，提前终止本机 adb 进程无法可靠释放设备上的触点。iOS 模拟器辅助程序在按下后同时等待持续时间、剩余预算和管道关闭，按下后中断仍发送一次抬起并等待传输确认。等待方向查询时关闭管道也会结束等待。抬起不改变原有超时或断连结论。

## 5. 观测与异常结束

[轻量观测方案 B](https://github.com/MimicHunterZ/MobileUse/issues/53)是后续工作，只关联一次手势。冻结几何只能用于推断，接收证据无法关联到原引用时保留未知。SDK 在按下时保留目标信息，结合窗口、时间、指针、位置和顺序核对事件。外部触摸没有命令 ID，并发手势无法区分时保留未知。抬起时即使已出现新节点，也不能用它替换按下时的对象。

窗口收到触摸只确认输入到达窗口。UIKit 可利用直接取得的触摸视图和控件事件。Compose 和 SwiftUI 的共享宿主、Flutter 的命中路径都可能对应多个手势。保留已观测到的取消、接管和同时接收，不依赖私有消费链、常驻轮询或替换业务 Binding。业务变量与执行路径由[对象探针](../adr/0008-drop-embedded-js-engine.md)、[事件流](https://github.com/MimicHunterZ/MobileUse/issues/35)与[自动放行断点](../adr/0009-mused-managed-native-debugging.md)另行处理。

| 阶段 | 失败与清理 |
|---|---|
| 尚未提交 | 参数、锁、前台、能力、定位或选点失败时不发送，撤销已启动的观测。 |
| 输入可能已送达 | 取消或超时后停止后续工作，后端支持时释放仍按下的输入。补发抬起也可能触发点击。报告释放失败或状态未知，禁止自动重放或换后端补发。 |
| 后端确认发送 | 记录实际发送结果，接收证据不足时标明原因。观测结束、会话断开或截止时间到达时清理本次监听，丢弃迟到回包。 |

[交付验收](https://github.com/MimicHunterZ/MobileUse/issues/54)从真实 CLI 进入，以示例新增回调、焦点、滚动位移和主动重采后的状态独立判断结果。先在无观测时验证输入，再对照普通摘要与明细模式，确认开启观测不改变手势次数或业务行为。
