# UI 操作架构

按引用操作时，SDK 在手势开始前复核原控件，`mobileuse-daemon` 读取当前几何并计算轨迹，设备后端提交输入。按下后不追踪新目标。发送结果与操作后的界面变化分别报告，见[命令契约](../../.agents/skills/mobileuse/SKILL.md#判断输入结果)。

## 1. 进程与职责

```mermaid
flowchart TB
    P["各框架 Provider"] -->|"采集时提供几何事实"| SDK["宿主 SDK 合并子树"]
    SDK -->|"完整采集"| S
    C["mobileuse CLI"] --> Q
    subgraph D["开发机 · mobileuse-daemon"]
        S["SnapshotStore 与 RefSpace"] --> R["LiveResolver"]
        Q["输入执行与动作路由"] -->|"按引用"| T["TargetResolver"]
        T -->|"当前实现"| R
        R -->|"目标几何 · 屏幕 px"| G["统一选点与轨迹计算"]
        Q -->|"设备约束"| G
        G --> V["提交前复核"]
        Q -->|"显式坐标"| G
        V --> B["设备输入后端"]
    end
    Q -->|"当前输入框"| E["Debug SDK 编辑服务"]
    E -->|"InputConnection / UITextInput"| A
    B -->|"adb 或模拟器 HID"| OS["系统输入分发"]
    OS --> A["App 窗口与控件"]
    A -.->|"操作后刷新"| SDK
```

[InputRouter](../../packages/mobileuse-daemon/src/input/input-router.ts) 使用 [LiveResolver](../../packages/mobileuse-daemon/src/input/live-resolver.ts) 一次查询手势的全部目标，结合设备约束生成操作计划。显式坐标绕过引用解析。[调度模块](../../packages/mobileuse-daemon/src/input/input-dispatch.ts) 提交计划并组装回执，设备后端只接收量化后的动作。

[输入执行模块](../../packages/mobileuse-daemon/src/input/input-execution.ts) 负责设备队列、取消与发送状态。CLI 从命令开始计算截止时间。排队、发现、定位和发送共用预算，截止后只留出回传已有结果的时间。新增手势可复用定位和执行路径，后端无法执行时在提交前拒绝。

## 2. 一次按引用操作

下图以单次点击为例。[双击](#双击)也只提交一次手势。

```mermaid
sequenceDiagram
    participant C as mobileuse
    participant D as mobileuse-daemon
    participant R as TargetResolver
    participant S as SnapshotStore
    participant B as 设备后端
    participant A as 目标应用
    C->>D: 动作、引用与锁
    D->>D: 入队续期，出队复核原锁并确认唯一 App 会话
    D->>R: 应用会话、引用与取消信号
    R->>S: 校验引用归属并换算目标编号
    S->>A: ui.getTree，指定本次手势的目标
    A-->>S: 核对身份，返回当前完整树
    S-->>R: 归一化节点和本次索引
    R-->>D: 各目标的当前几何与屏幕参数
    D->>B: 核对屏幕、前台窗口与系统占用
    B-->>D: 当前设备约束
    D->>D: 计算落点或轨迹
    D->>D: 复核取消状态、原连接、前台状态、设备约束与截止时间
    alt 解析或复核失败
        D-->>C: 未发送，清理本次准备
    else 允许发送
        D->>B: 提交一次输入
        par 设备回执
            B-->>D: 发送状态
        and 系统分发
            B->>A: 系统路由触摸
        end
        opt 设备确认发送且应用可采集
            D->>A: ui.getTree，等待界面帧
            A-->>D: 当前完整树或错误
            D->>D: 保存完整树并与差异基线比较
        end
        D-->>C: 原目标、实际位置、发送状态与界面结果
    end
```

设备队列覆盖准备、发送、操作后采集和清理。[设备锁](../architecture.md#4-设备锁与命令调度)自然到期不打断执行。异步发现后及提交前复核连接、取消状态和总截止时间。操作后采集失败保留设备回执。

显式坐标保留原位置，省略目标的滑动按屏幕确定轨迹，物理按键直接走设备路径。这些操作只要求设备锁。若指定 App 或使用引用，解析应用后和提交前都要核对同一连接的前台状态，后台返回 `APP_NOT_FOREGROUND`。无应用关联时只报告设备发送结果。

## 3. 会话引用与操作后比较

[会话绑定](ui-snapshot.md#6-引用与快照生命周期)限定设备、进程、连接和原目标。SDK 检查指定编号是否唯一、挂载和可用。`mobileuse-daemon` 还核对手势所依赖的窗口根、祖先、遮挡者和独立子动作。证据冲突只影响相关操作。失败状态见[引用检查](#实时定位)。

[操作后采集](../../packages/mobileuse-daemon/src/input/observe.ts)与定位查询分开。前者写入完整文件，再用[界面比较](../../packages/mobileuse-daemon/src/snapshot/changes.ts)按引用对照两次完整记录。节点重新挂载或换父时保留可确认的原编号。整体返回规则见[界面变化](../../.agents/skills/mobileuse/SKILL.md#操作后的界面)。采集时刻和点击回调可能分属不同帧，差异可包含其他异步更新。

### 实时定位

按 [ADR 0017](../adr/0017-session-node-references.md)，SDK 重新查询原控件的边界、裁剪、变换和遮挡。`mobileuse-daemon` 结合当前屏幕、系统栏和键盘区域确定位置。其他窗口的覆盖和模态窗口不影响选点，点击由当时的上层窗口接收，见[讨论草案 #58](https://github.com/MimicHunterZ/MobileUse/issues/58)。

同一引用可以跨多次移动或滚动使用。旧控件销毁时不会自动改点同名控件。原对象被列表复用时，操作作用于它当前展示的内容。读取位置到实际按下之间，页面仍可能变化。

落点规则见[选点和坐标](#选点和坐标)。始终只发送一次。显式坐标不参与选点。

Compose 通过宿主和布局实例确认当前节点。重组后重新读取语义和位置。仅有 `pointerInput` 的节点即使没有 `click` 声明，也可以按有效引用操作。

SwiftUI 在原宿主内按[弱属性和精确元类型](ui-snapshot.md#swiftui)复核目标。仅重建内部文字时，仍可按原按钮引用点击。按钮本身重建或候选冲突时拒绝发送。能确认身份但只有共享布局且缺少独立手势区域时返回 `UNSUPPORTED`。重叠控件可能对应相同位置，父子手势也可能同时触发。

Flutter 按原 Element 读取当前绘制对象、坐标、裁剪和遮挡。引擎替换后从 `find` 或 `tree` 取得新引用，另一引擎中仍存活的控件可以继续使用。

例如，点击导航项文字的引用，透明兄弟层可能收到点击并触发导航。加载遮罩也可能接走输入，禁用控件可能不触发回调。快照的 `blocked` 提示仍然保留。需要确认业务效果时检查页面变化。取舍见 [ADR 0012](../adr/0012-reference-tap-occlusion.md)，列表复用后的身份判定见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

| 引用检查 | 错误 |
|---|---|
| 原目标已销毁、无所属会话或连接已更换 | `STALE_REF` |
| 原对象暂时脱离层级或无法确认原目标 | `NOT_HITTABLE` |
| 有多个候选目标 | `AMBIGUOUS` |
| 未分配的编号 | `NOT_FOUND` |
| 使用页面编号 | `INVALID_ARGS` |
| 窗口根或依赖编号冲突，或关联证据不一致 | `PROTOCOL_MISMATCH` |
| 边界为空、隐藏、几何不足、仅有共享位置或不在默认屏 | `UNSUPPORTED` |
| 目标在屏幕或祖先视口外 | `OFFSCREEN` |
| 确认没有可用触摸位置，例如窗口不可触摸、系统栏或键盘完整覆盖 | `NOT_HITTABLE`，退出码 3，`error.message` 给出依据 |
| 准备期间键盘或系统栏区域变化 | `UNSUPPORTED`，退出码 6 |

iOS 模拟器点击使用随 `mobileuse-daemon` 分发的 macOS 辅助程序，部署目标为 macOS 15.6，开发机还需满足所选 Xcode 的系统要求。随包提供的方向查询与触摸计数程序在 Apple Silicon 的 iOS 模拟器内运行，最低部署目标为 iOS 15.0。[模拟器 HID 服务](#4-设备后端与框架扩展)不支持输入时返回 `UNSUPPORTED`。

### 输入失败回执

`tap`、`doubletap`、`longpress`、`swipe`、`drag`、`gesture` 和物理按键失败时，CLI 在 `error.data` 中报告[输入发送状态与释放状态](../../GLOSSARY.md#ui-操作)。[编辑操作](#编辑操作)沿用下表的 `delivery`，省略 `release`。

| 失败时机 | 错误码 | 回执 |
|---|---|---|
| 写入输入请求前，包括参数、握手或编码失败 | 保留原错误码 | `delivery=not_sent` |
| 写入后在本地超时或断连 | `TIMEOUT` 或 `DISCONNECTED` | `delivery=unknown`、`release=unknown` |
| 收到 `mobileuse-daemon` 的有效输入错误回执 | 保留远端错误码 | 原样保留回执及附加信息 |
| 输入错误响应缺少回执、回执字段冲突或成功响应与请求不匹配 | `PROTOCOL_MISMATCH` | `delivery=unknown`、`release=unknown` |

若 CLI 取消请求或断开连接后无法接收失败回执，且释放状态仍为 `unknown`，`mobileuse-daemon` 会将时间、动作、错误码和未知状态写入 `$MOBILEUSE_HOME/input-errors.log`。

### 快照几何证据

[协议](../../protocol/schema/ui.ts)按需携带几何扩展。采集时只记录几何事实，当前不为全树预计算点击位置。

| 依据 | 用途与边界 |
|---|---|
| `bounds`、`screen`、完整树层级 | 给出采集时的范围和坐标系。矩形可能是未裁剪边界或变换后的外接框。父子关系不自动表示裁剪，树顺序也不必然等于触摸顺序。 |
| `visibility`、`actions`、`state` | 识别隐藏、视口外、中心遮挡提示和独立子动作。单个 `blocked.byId` 无法恢复全部遮挡区域，未声明点击不排除纯手势。 |
| `occlusion`、`hitPath` | 复用已验证的裁剪、剩余矩形、路径与填充规则。区分普通覆盖与系统限制。剩余矩形为空时须结合原因判断。 |
| [`touch`、`window`](ui-snapshot.md#android-触摸区域) | Android View 与 Compose 在采集时保留矩形裁剪和相关遮挡编号，View 还提供路径裁剪标志，窗口根另记录窗口约束。额外的关联编号与 `blocked.byId` 一同解析，保留透明监听器和禁用控件。窗口根缺少 `window` 时按默认屏、可触摸处理。 |

缺少可选扩展时按已有可信信息判断。普通独立矩形可以直接参与计算。空框、共享宿主、纯绘制占位或无法复核的裁剪不能仅靠外接框强行选点。

## 4. 设备后端与框架扩展

Android 复用 adb。iOS 模拟器输入由 [SimulatorInput](../../packages/mobileuse-daemon/src/input/simulator-input.ts) 按 UDID 启动并复用[原生辅助程序](../../packages/mobileuse-daemon/native/indigo.m)。模拟器从设备列表消失或守护进程停止时关闭对应进程。连接中断后，下一条命令重新建立连接。运行时无需 idb、其伴随服务或 Python。

[单指计划](../../packages/mobileuse-daemon/src/input/touch-plan.ts)将选点后的点击、双击、长按、滑动和拖动转换为与自定义手势相同的关键帧。两端在设备队列内读取屏幕，准备计划后再复核一次。准备完成只表示后端能执行整份计划，守护进程发出执行许可才登记提交。iOS 的[执行器](../../packages/mobileuse-daemon/native/indigo-gesture.m)共用单调时钟、线性插值、活动触点和中断清理。点击与双击中的每次点击按住 [50 ms](../research/ui-input.md#ios-点击时长选择)，自定义时间点保持原值。

CoreSimulator 由多套 Xcode 共享。辅助程序读取实际提供 `SimDevice` 的框架版本 `CFBundleVersion`，按数字比较，依据见 [idb 的传输选择](https://github.com/facebook/idb/blob/main/FBSimulatorControl/HID/SimulatorHIDTransportSelection.swift)。低于 1155.4 时使用 Indigo，1155.4 及以上的触摸使用 [DTUHID](../../packages/mobileuse-daemon/native/dtuhid.m)。版本未知、所需能力不可用或计划超出后端容量时，首次按下前返回 `UNSUPPORTED`。单条命令固定使用同一模拟器启动实例及连接，禁止切换后端补发。

DTUHID 按 UDID 查找 UniversalHID 的 XPC 端点。首次连接前，[计数程序](../../packages/mobileuse-daemon/native/hid-counter.m)记录模拟器内已有的虚拟触屏。连接后按 Usage Page 13、Usage 4 查找主触屏的服务编号，匹配唯一新增的 CoreDevice 触屏注册 ID 和零计数。仅在这条全新空连接发送一次 `resetGestureState`，要求同连接屏障回复且该触屏的 `Digitizer` 计数恰好加一。复用时核对启动时间和计数。手势期间使用明确的取消报告，按下后重置可能触发点击。

每次只发送一帧，等同一注册 ID 的触摸计数恰好加一后才推进。释放时再等待原连接的屏障回复，排除断连自身产生的计数。计数丢失、偏移或连接失效后停止执行。未确认的释放保留 `release=unknown`，迟到的计数不得确认后续请求。传输确认与应用命中分开核对，见[就绪与释放对照](../research/ui-input.md#dtuhid-就绪与释放确认)。

坐标点击从主屏读取物理尺寸和当前界面方向，无需 SDK。CoreSimulator 的 `uiOrientation` 为 0 表示方向未知。此时辅助程序按需通过 `simctl spawn` 在指定模拟器中启动[方向查询程序](../../packages/mobileuse-daemon/native/orientation.c)，通过管道复用同一进程。每次请求都重新读取 SpringBoard 的活动界面方向并转换为主屏的方向枚举。管道关闭后查询进程退出。若无法确认方向，停止发送。

指定 App 时按照[模拟器发现规则](../architecture.md#3-发现与会话)确认归属，提交前复核连接。辅助程序在按下前检查启动时间、屏幕参数和截止时间，再将当前方向的全屏 px 转换为固定方向的归一化 HID 坐标。窗口偏移已包含在屏幕坐标内。辅助程序收到按下和抬起两次传输确认后才返回成功。可能已按下时不重试。

### Android 连接与选点

[AdbInput](../../packages/mobileuse-daemon/src/input/adb-input.ts) 通过 `adb -t` 指定[发现时的连接](../architecture.md#3-发现与会话)。即使序列号相同，连接编号变化后也会停止本次发送。规划前和辅助程序就绪后各读取一次默认显示屏当前方向的视口。指定应用时只扫描此设备，按已连接应用解析唯一目标，核对焦点窗口的显示屏、包名和进程。提交前检查连接与屏幕是否变化，并对 `MotionEvent` 实际使用的单精度坐标检查边界。未绑定应用时无需 `ui.getTree`。

[选点逻辑](../../packages/mobileuse-daemon/src/input/tap-point.ts) 按[选点和坐标](#选点和坐标)计算候选区域。矩形采用左闭右开的整数像素范围，直线和二次、三次贝塞尔曲线按扫描线计算内部区间，保留奇偶或非零填充规则。后端先量化坐标，选点逻辑复核量化后的点仍在区域内。曲线按纵坐标极值拆分为单调段，各段按下端点包含、上端点排除的数值区间计算交点。只剩单行区间时，优先选择能容纳较大正方形的内部点，避免最长单行贴近曲线边界。

设备后端从 `dumpsys window -a` 读取焦点和键盘触摸区域，从 `dumpsys input` 读取默认屏的系统栏触摸区域。准备期间键盘或系统栏区域变化时停止发送。选点不关联目标进程的实时输入窗口，也不使用快照中其他窗口的遮挡编号。其他窗口的覆盖不参与扣除和避让，上层模态窗口也不阻断发送，点击由发送时实际位于上层的窗口接收。跨窗口遮挡与模态识别暂不处理，候选方案见[讨论草案 #58](https://github.com/MimicHunterZ/MobileUse/issues/58)。窗口内的布局使用本次手势查询的记录。

### Android 触摸执行

[AdbInput](../../packages/mobileuse-daemon/src/input/adb-input.ts) 将已经选点的点击、长按、双击、滑动和拖动转换为[有序关键帧](../../packages/mobileuse-daemon/src/input/touch-plan.ts)，与自定义手势共用[轨迹执行器](../../packages/mobileuse-daemon/native/MobileUseGesture.java)。点击的按下和抬起分成两帧，使用相同的事件时间戳，按下确认后立即抬起。自定义轨迹仍要求单条轨迹内的时间严格递增。

[触摸连接](../../packages/mobileuse-daemon/src/input/adb-touch.ts)按设备和 `transportId` 复用。首次请求通过 `adb shell -T` 写入只读临时 JAR，以 shell 身份运行 `app_process`。[注入层](../../packages/mobileuse-daemon/native/MobileUseTouch.java)调用系统输入服务，逐次等待原生确认。应用由系统窗口分发接收触摸。发布包内含[构建产物](../../packages/mobileuse-daemon/native/build-touch.sh)，运行时只需 adb。

同一管道每次只处理一个编号的计划。设备端重新创建触点、时间和进度状态。收到 `ready` 后，守护进程复核屏幕、适用的占用区和焦点、设备连接、应用会话及预算，才发送首次执行许可。坐标操作也做两次屏幕查询。收到匹配的完整触点进度、帧序和 `sent` 后即可复用进程。编号冲突或进度异常会关闭管道。设备离线、连接变化或守护进程退出也会关闭管道，shell 在退出、挂断或收到终止信号时删除本次部署的临时文件。

### iOS 引用点击

[UIKit 采集](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift)在唯一可见前台场景中按窗口层级遍历。多个活动场景同时有可见窗口时，完整采集返回 `AMBIGUOUS`。节点和无障碍元素的容器坐标只转换一次，窗口原点用于描述位置。部分裁剪保留有效矩形，非轴对齐的控件和裁剪祖先保留屏幕路径。所有以 pt 上报的节点按左闭右开的范围将矩形两端分别向上取整，保留落在亚像素窄边内的整数坐标。仅有同窗口矩形局部遮挡时，优先从 `hitTest` 记录的剩余区域选点。涉及路径或其他窗口时，按遮挡者所属窗口筛选命中分区，与对应路径求交。遮挡排空所有候选点后仍按原有效区域点击一次。操作时与 Android 共用实时查询和选点入口。

SwiftUI 在当前宿主采集期间解析[挂载与布局](ui-snapshot.md#swiftui)。无法唯一关联时保留原生层级，根据可核验的身份判断引用是否仍可操作。按钮按手势绑定位置与视口的交集选点，文字可用独立绘制范围。同窗口的 SwiftUI 遮挡通过 `byId` 定位上层节点，复用目标的路径与裁剪计算。手势优先级不指定业务接收者。

模拟器 Debug SDK 监听 UIKit 键盘位置和隐藏通知，握手后按连接推送最近的键盘区域。该事件独立于只读 UI 模块。引用点击只使用与当前屏幕尺寸和方向相符的区域，按屏幕比例换算成 px。准备前后区域发生变化时停止发送。没有有效通知时不推算键盘位置。窗口内的几何信息只在按下前查询一次。

### 编辑操作

[`type`](../../.agents/skills/mobileuse/references/type.md)、[`fill`](../../.agents/skills/mobileuse/references/fill.md) 和 [`key action`](../../.agents/skills/mobileuse/references/key.md#触发编辑器动作) 在设备队列里重新选择应用。省略 `--app` 时也先扫描，所有已连接进程参与唯一性判断。[守护进程](../../packages/mobileuse-daemon/src/input/editor.ts)检查 SDK 声明的 `input.{type,fill,performEditorAction}` 能力，提交前复核设备、原连接、前台和剩余时间。协议版本 2 向后兼容：旧版未声明 `input` 模块的 SDK 会在发送前返回 `UNSUPPORTED`（`delivery=not_sent`）。编辑命令不解析节点引用，也不主动点击。应用可在响应输入或动作时切换焦点。

两端有两处平台差异：Android 由守护进程经 `dumpsys window` 核对默认屏焦点窗口的包名与 PID，SDK 在编辑连接指定的 Handler 上执行；iOS 模拟器无 `dumpsys` 焦点窗口查询，守护进程复核设备在线、会话连接与前台状态，应用是否处于活跃前台、是否唯一前景场景以及当前有效焦点由 iOS SDK 在 `@MainActor` 主线程原子核对。

#### Android

[Android SDK](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/ServedEditor.kt) 在主线程定位有焦点的窗口与 View，核对输入法管理器正在服务该 View 且接受文本，读取当前连接和编辑器信息。连接只供本次请求使用。缺少编辑连接返回 `NOT_FOUND`，系统内部字段不可用返回 `UNSUPPORTED`。[编辑服务](../../sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/InputModule.kt) 使用连接指定的 Handler，未指定时使用宿主 View 的 Handler。每次写入前检查取消状态，复核原窗口、View、连接和编辑器信息。Flutter 在此时额外[检查编辑客户端](flutter.md#编辑客户端)。

| 操作 | Android 编辑器收到的请求 |
|---|---|
| `type` | 结束组字，保留框内已有文字。在光标或选区调用一次 `commitText(text, 1)`。 |
| `fill` | 结束组字并请求全选。分别读取选区前后一个字符，仅在两侧都明确为空时提交一次文本。空串用于清空。Compose 的全选返回值可能与实际选区不同。 |
| `key action` | 优先使用带标签的自定义动作，否则从 `imeOptions` 提取明确动作。调用一次 `performEditorAction`，无明确动作返回 `UNSUPPORTED`。 |

#### iOS 模拟器

[iOS 编辑服务](../../sdk/ios/Sources/MobileUseUIKit/UIKitInputService.swift)（编辑状态机见 [InputEditorEngine.swift](../../sdk/ios/Sources/MobileUseUIKit/InputEditorEngine.swift)）仅使用公开 API（`UIResponder`、`UITextInput`、`UITextInputTraits`），不依赖 iOS 私有 API 或 Flutter 私有字段，`MobileUse` / `MobileUseUIKit` 保持零 Flutter 依赖。覆盖 UIKit（iOS 15+）、SwiftUI（iOS 16+）与 Flutter（3.35+，iOS 16+ 模拟器）。

执行全部在 `@MainActor` 同步完成，先按以下规则定位当前编辑器：

1. 复用 [`UIKitSnapshot.activeWindows()`](../../sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift) 规则校验 `UIApplication.shared.applicationState == .active` 与唯一前景 `UIWindowScene`：非 `.active`（含后台或系统弹窗遮挡）或无可见前景应用窗口返回 `APP_NOT_FOREGROUND`；多个前景场景同时含可见非 `UITextEffectsWindow` 窗口返回 `AMBIGUOUS`。
2. 通过公开 `UIApplication.shared.sendAction(_:to: nil, from: nil, for: nil)` 捕获当前 `firstResponder`。
3. 核对 `firstResponder` 遵守 `UITextInput`、所属可见窗口位于本次 `activeWindows()` 中，且 `canBecomeFirstResponder == true`（在 Flutter 失焦短窗口内拦截已失效客户端，见[Flutter 编辑客户端](flutter.md#编辑客户端)）。任一条件不满足返回 `NOT_FOUND`。SwiftUI `@FocusState = nil` 在下一帧生效，以到达 `@MainActor` 时的实时状态为准，不加固定等待。

| 操作 | iOS 模拟器编辑器收到的请求 |
|---|---|
| `type` | 校验 `selectedTextRange` 非空（否则 `UNSUPPORTED`）。越过写入边界后，若存在 `markedTextRange` 先调 `unmarkText()` 保留组字文字；对 `UITextField` / `UITextView` 按 UTF-16 `NSRange` 预检 `delegate` 的 `shouldChange*`（返回 `false` 立即停止并报告 `delivery=sent`，保留应用拦截或改写）；密码 `UITextField`（含 SwiftUI `SecureField`）通过 `replace(selectedTextRange, withText: text)` 仅修改当前选区，避免 UIKit 内部状态在 `insertText` 时清空既有内容；其余标准框与非 UIKit 编辑框（如 `FlutterTextInputView`，跳过 `shouldChangeText` 以免 `type "\n"` 误触发提交）调用一次 `insertText(text)`。 |
| `fill` | 校验文档起止范围 `all` 非空（否则 `UNSUPPORTED`）。`markedTextRange == nil && all.isEmpty && text.isEmpty` 时直接返回 `delivery=sent`，避免空框重复清空触发多余回调。越过写入边界后，先 `unmarkText()` 并重算全文 UTF-16 范围；对 `UITextField` / `UITextView` 预检 `delegate` 的 `shouldChange*`；通过后单次原子调用 `replace(all, withText: text)`，兼容 Flutter `enableInteractiveSelection: false` 且拒绝清空时不残留全选选区。 |
| `key action` | 核对遵守 `UITextInputTraits` 且 `returnKeyType != .default`，且非多行 `UITextView`（含 SwiftUI `TextEditor`），否则返回 `UNSUPPORTED`。`UITextField`（含 SwiftUI `TextField` / `SecureField`）先查 `delegate?.textFieldShouldReturn?(tf) ?? true`，返回 `true` 时再调 `insertText("\n")` 以覆盖 `.primaryActionTriggered` 与 `.onSubmit`，无双触发且不插换行；其他 `UITextInput`（含 `FlutterTextInputView`）在写入前确认响应 `shouldChangeText(in:replacementText:)` 且 `selectedTextRange` 非空，再调用一次 `shouldChangeText(in: range, replacementText: "\n")` 派发动作。 |

#### 发送确认与失败语义

CLI 和守护进程分别跟踪各自的 RPC 写入。编辑请求写出后，只有 SDK 明确确认尚未越过写入边界（包括参数/解码错误、缺能力、非活跃前台、多前景、无有效焦点、无明确动作、多行拒绝、提前取消）时才报告 `delivery=not_sent`。一旦进入写入边界（结束组字、全选、委托预检、文本写入或提交动作均可能触发应用回调），此后发生异常、取消或超时均报告 `delivery=unknown`，省略 `release`，不自动重发。收到有效成功响应后返回 `via=sdk`、`delivery=sent`，继续[观察界面](live-node-queries.md)。采集失败保留回执并标明 `ui.kind=unavailable`。应用仍可过滤或拒绝文本，业务动作需单独核实。Android 方案取舍见 [ADR 0028](../adr/0028-android-editor-input.md)。

### 设备按键

[`key`](../../.agents/skills/mobileuse/references/key.md) 的物理按键复用设备队列和截止时间，跳过引用解析、屏幕方向查询和选点。指定应用时，两端共用前台检查，Android 另核对默认屏焦点窗口的包名和 PID。指定应用时，发送后尝试采集。HOME 使应用退到后台时，采集失败仍保留设备回执。

Android 通过一次 `input keyevent` 发送，退格使用 `KEYCODE_DEL`。iOS 模拟器按键仍需 Indigo，辅助程序在当前启动周期内按 SimulatorKit 可用的构造函数声明 HOME 和键盘能力，发送前复核启动时间。ENTER 和 DELETE 使用 Return 和 Backspace 的 HID usage。按下确认丢失时仍尝试抬起，禁止补发按下。

### 选点和坐标

1. SDK 将框架局部几何转换到屏幕空间，`mobileuse-daemon` 在发布时[归一到截图 px](../../packages/mobileuse-daemon/src/tree/tree-units.ts)，包括裁剪、剩余矩形和路径。偏移、方向和比例只换算一次，新增关联编号与节点一起全局化。
2. 比较目标查询结果与当前屏幕方向、尺寸等定位依据，变化导致坐标失效时停止发送。把目标几何与快照中的裁剪、窗口限制及设备可核实的系统栏、键盘区域结合。操作期间这些约束变化时复核。应用内新弹窗和布局移动不从设备状态识别。
3. 保留 [ADR 0012](../adr/0012-reference-tap-occlusion.md) 的点击规则。扣除系统和窗口限制后，优先避开普通遮挡和[独立子动作](../adr/0006-control-capabilities.md)，按矩形短边、面积选择内部点。只有 1 px 露出也保留。同窗口普通控件全部覆盖时，在扣除普通覆盖前的有效区域取中心或合法内部点，不越过键盘或系统栏。保留孔洞、分离区域与路径，复核设备量化后的落点。滑动另查起止点与轨迹。
4. 混排按具体后代计算。例如 Flutter 只遮住原生挂载点中间的按钮时，分别用三个按钮的区域与遮挡证据求交。挂载点中心的 `blocked` 不能推及整棵子树。反向覆盖同理。
5. 视口外返回 `OFFSCREEN`。系统或窗口限制排空有效区域时返回 `NOT_HITTABLE` 并解释依据。普通覆盖、单点落空、有限样本、静态提示和窄边都不足以证明这一点。几何不足返回 `UNSUPPORTED`。透明导航层或加载遮罩可能接收点击，见 [#56](https://github.com/MimicHunterZ/MobileUse/issues/56)。禁止真实输入试探或补发。

### 双击

`InputRouter` 只选点一次，将 `doubletap` 和间隔作为一个手势交给设备后端。两端在同一计划内执行两组按抬，从第一次抬起确认后开始计时，关闭标准输入可中断等待。

第二次按下前，Android 对限定应用复核焦点窗口的包名和 PID，iOS 模拟器核对启动时间与屏幕参数。后端通过原连接请求继续，`mobileuse-daemon` 复核取消状态、设备、应用会话、前台、引用和截止时间。复核通过后才允许第二次按下。

两端在每次确认按下和抬起后立即报告一次点击。[双击状态机](../../packages/mobileuse-daemon/src/input/doubletap.ts)校验两次确认与继续请求的顺序，允许第二次按下后将释放状态改为未知，收到第二次确认后恢复为已释放。后端单独报告命令的最终结果。中断或进程异常退出时，通用执行模块在[失败回执](../../.agents/skills/mobileuse/references/doubletap.md#中断后核对进度)中保留已确认的进度。Android 第二次按下前复核失败时立即返回原错误和已完成的点击次数，设备队列继续等待辅助进程退出。

### 滑动轨迹

[轨迹选择](../../packages/mobileuse-daemon/src/input/swipe.ts)沿滑动方向合并相邻像素区间，在扣除窗口裁剪、系统栏和键盘后的连续区间内安排整段直线。比例按最长连续区间计算。普通遮挡和有独立动作的子项只影响起点偏好。按下后由系统分派整段手势，途中跨过其他子项也不再解析引用。

两端按单调时钟计算直线插值。Android 和 DTUHID 提交终点移动后抬起。Indigo 由抬起事件携带终点。中断时停止后续移动，按[后端能力清理](#长按与中断)。

Indigo 滑动期间，辅助程序向 `mobileuse-daemon` 报告已确认的触点和模拟器启动时间。若辅助程序意外退出且请求仍有预算，新进程核对启动时间后尝试在最后确认的 HID 坐标单独抬起。原请求仍返回 `DISCONNECTED` 和 `delivery=unknown`，只有收到抬起确认后才标记 `release=confirmed`。

### 拖动

`InputRouter` 在按下前从同一次实时查询解析两端引用，提交前复核两端的有效性。引用按点击规则选点，再按屏幕坐标计算[直线轨迹](../../.agents/skills/mobileuse/references/drag.md#选择目标和时序)。设备后端在同一次触摸内控制起点等待、移动和终点停留。

两端均省略时长为零的停留段。起点等待结束时只更新移动段的起算时间，直接开始插值，移动段即使只有 1 ms 也会提交终点 MOVE，确认后才开始终点停留。等待期间不生成周期性 MOVE。Indigo 在相邻移动之间保留约 16.67 ms 的完整帧间隔，避免 SimulatorKit 合并最后一次移动。默认到达终点后直接抬起。

### 自定义手势

[`gesture`](../../.agents/skills/mobileuse/references/gesture.md) 一次提交全部轨迹。CLI 从参数或标准输入解析 JSON，Code Mode 复制数组，二者共用结构和时间顺序校验。按引用时依据原节点实时查询得到的完整 `bounds` 将整组坐标换算为屏幕 px。引用只提供坐标系，跳过点击选点、遮挡避让和滑动区间选择。所有显式关键点在量化前后都需落在当前屏幕内。

[轨迹准备](../../packages/mobileuse-daemon/src/input/tracks.ts)按时间合并各指的关键点。每个时刻只传递退出的触点编号以及新开始或改变的线段，未改变的触点沿用原线段。同刻先释放再加入，复用已释放的编号。分配过的编号数量就是最大同时接触数。准备后复核屏幕、设备、会话、焦点、取消及剩余时间。首指按下后的每组触摸沿用同一次定位，设备队列覆盖整个时间轴，包括没有活动触点的空档。

辅助程序按单调时钟计算所有活动触点的线性插值。显式关键点即使已经晚于计划也按顺序提交，下一区间从上一关键点确认后开始计时。这样折返、到达后停留、其他手指加入和组间空档一起顺延，总截止时间保持不变。辅助程序在原生事件获确认时记录时间，再报告关键点序号及相对起点的实际耗时。[守护进程](../../packages/mobileuse-daemon/src/input/track-progress.ts)复核顺序与时长，以最后一次抬起或计划内取消获确认的时间为终点，排除随后写出进度的等待。绑定支持采集的应用时，整组成功后只观察一次。

- [Android](../../packages/mobileuse-daemon/native/MobileUseGesture.java) 按单次 `MotionEvent` 的 16 指限制检查并发数。每个事件用当前数组索引编码增减动作，触点 ID 在整个接触期间保持不变。默认逐指抬起。`--end cancel` 对应协议字段 `endAction=cancel`，在最后一帧完成移动后，用当前序列的 `downTime` 和仍按下的全部触点发送一次 `ACTION_CANCEL`，跳过该帧的逐指抬起。已结束的触点不受影响。计划内取消获确认后仍需 `idle`、最后一帧和 `sent` 才能报告成功。
- DTUHID 使用 58 字节的触摸报告，每帧最多 5 个槽位，显式包含离开和保留的触点。按轨迹编号保持触点身份，报告内的槽位可变。最后一帧按 `endAction` 抬起或一次取消所有仍按下的触点。取消后换用另一组触点编号，避免系统忽略下一次按下。
- [Indigo](../../packages/mobileuse-daemon/native/indigo-gesture.m) 仅允许正常抬起，显式取消在提交前返回 `UNSUPPORTED`。对普通单指和双指使用原生 Indigo 构造器。三指以上或部分触点先退出时，按本机模板核对消息大小、记录数、坐标及触点状态。构造器会沿用上一条双指消息的第二指。扩展路径只取单指模板的聚合记录和第一指记录，独立填写每指身份、位置与释放状态。抬起时显式提交退出的触点，避免下一组触摸继承旧位置。模板不兼容时在首次按下前返回 `UNSUPPORTED`。

辅助程序在按下前报告可能活动的触点，写完进度后再次检查取消与截止时间。若首次按下前已取消，辅助程序返回 `expired`，守护进程据此报告 `delivery=not_sent`。没有按下或抬起的显式关键点由移动事件提交，包括坐标不变的停留终点。

每组触点全部释放后，辅助程序报告 `idle`。还有后续触摸时，下一组可能已经按下，进度消息仍在传输。此时中断且未收到清理确认，守护进程返回 `release=unknown`。只有最终释放或中断清理得到确认，才报告 `release=confirmed`。

Indigo 在原生层区分 HID 返回错误与等待确认到期。按下或移动未得到确认，守护进程在回执等待期内收到清理抬起的确认时，前者报告 `DISCONNECTED`，后者报告 `TIMEOUT`。若已有主动解锁等中断原因，则保留该原因。两种情况都保留 `delivery=unknown`，及时确认抬起时报告 `release=confirmed`，仍在等待时报告 `release=unknown`。

Android 辅助程序在发出 `ready` 前记录设备单调时间。守护进程收到 `ready` 时计算剩余预算，复核通过后交给设备。设备从已记录的时间起算，复核和 `continue` 传输消耗同一份预算。这样无需同步两端时钟，设备侧的截止时间可能提前一个就绪消息的传输时长。实际手势时长仍从执行轨迹时开始计算。

在回执等待期内收到完整的 `sent` 时，保留已验证的发送结果和时长。此时若已取消，绑定应用的观察结果为 `ui.kind=unavailable`。[设备队列](../../packages/mobileuse-daemon/src/input/input-execution.ts)等待本次观察或故障清理完成。辅助进程异常退出时，Android 在 shell 确认原执行进程结束且原连接仍有效时，按原按下时间、触点 ID 和已知位置尝试取消，Indigo 在确认同次模拟器启动后尝试补发抬起。DTUHID 不在新连接上补发。只清理尚未结束的触点，不重放手势。

### 长按与中断

点击、双击、长按、滑动和拖动共用设备队列、引用校验、选点和提交前检查。长按时长从设备按下开始计算。客户端取消、主动解锁、命令超时或绑定的 SDK 连接关闭时，尚未提交的请求停止发送。已提交的请求进入清理，设备队列等到后端结束才处理下一项。调用方可能先收到[释放状态未知的回执](../../.agents/skills/mobileuse/references/longpress.md#中断后检查释放状态)。

Android 在静止按压时等待指定时长，不合成移动。超时、主动解锁或断连时关闭标准输入。辅助程序在等待和事件之间检查中断，仍有活动触点时尝试发送一次 `ACTION_CANCEL`。双击间隔和组间空档没有触点，直接停止。清理成功仍保留原错误，后续独立命令重新启动辅助程序。

iOS 模拟器辅助程序同时等待持续时间、剩余预算和管道关闭。中断后还有活动触点时，DTUHID 在原连接上尝试一次整组取消，Indigo 尝试提前抬起，可能引起点击或放置。双击间隔和组间空档直接停止。等待方向查询时关闭管道也会结束等待。清理保留原始错误。

## 5. 发送与接收证据

设备后端确认按下、抬起或按键发送后，系统仍可能将事件交给其他窗口、遮罩或父控件。操作后界面也可能包含异步更新。验收时分别核对位置、触摸接收者和业务回调，见[三端实验](../research/ui-input.md#可达区域与实际命中)。

当前[回执](../../.agents/skills/mobileuse/SKILL.md#判断输入结果)报告发送状态和可取得的界面变化。按手势关联接收事件的方案见[观测调研](../research/ui-input.md#观察能确认的内容)与 [#53](https://github.com/MimicHunterZ/MobileUse/issues/53)。
