# `muse tree` 实现细节

> 状态：草案 v0.1。架构背景见 [architecture.md](../architecture.md)，CLI 总览见 [cli.md](../cli.md)。

## 1. 命令与职责边界

```bash
muse tree [@ref] [--full] [--depth N] [--format yaml|json]
```

| 层 | 职责 |
|---|---|
| `muse` CLI | 参数解析、将 `mused` 返回的 RPC 结果按模式输出为裸 YAML 或统一 JSON 信封 |
| `mused` | 校验设备锁、向 SDK 发 `ui.getTree`、缓存完整快照（生成 `snapshotId`）、把 SDK 快照内编号换算为全局递增的 `@ref`（§4.4）、执行压缩与 YAML 序列化、在 `--format json` 时将 `screen` 与 `bounds` 同步换算为物理像素（`unit: "px"`） |
| SDK | 主线程采集节点树与三态可见性、通过 `NodeRegistry` 分配快照内整数编号、附带实时 `screen` 参数 |

**为什么压缩和 YAML 序列化放在 `mused` 而不是 SDK**：
1. 规则只用 TypeScript 写一份，避免 Android / iOS 双端漂移；
2. `mused` 本来就要留存完整快照供 `muse diff <snapshotId>` 使用；
3. 后续调整折叠启发式或 YAML 模板无需发版更新 SDK。

## 2. 端到端数据流

```mermaid
sequenceDiagram
  participant CLI as muse CLI
  participant D as mused
  participant SDK as App SDK
  CLI->>D: tree {rootRef?, full, depth?, format}
  D->>D: 校验锁 & 排队
  alt 无 rootRef（拍新冻结快照）
    D->>SDK: ui.getTree {includeHidden: true}
    SDK->>SDK: 主线程采集窗口 + NodeProvider + 可见性 + 分配本地 id (1..N)
    SDK-->>D: {screen, roots[], pages?, maxLocalId}
    D->>D: 本地 id → 全局递增 @ref，存完整冻结快照 → snapshotId
  else 指定 rootRef（查当前快照缓存）
    D->>D: 校验 RefSpace，直接从当前完整快照中定位 rootRef 子树（0 RPC）
  end
  alt format == yaml (默认)
    D->>D: 压缩折叠(非 --full) → 按 --depth 截断 → 序列化为裸 YAML
    D-->>CLI: RPC result {snapshotId, yaml, truncated?}
    CLI->>CLI: 直接输出 result.yaml
  else format == json
    D->>D: 将 screen 与 bounds 同步换算为物理像素（unit="px"）→ 可选压缩/截断
    D-->>CLI: RPC result {snapshotId, screen, tree, truncated?}
    CLI->>CLI: 封装输出 JSON 信封 {ok, command, data, meta}
  end
```

## 3. 协议 Schema（`ui.getTree`）

```ts
// Request
interface UiGetTreeParams {
  includeHidden?: boolean;  // 默认 true，供 mused 统计 +N hidden、tree @ref 局部展开与 diff
}

// Response
interface UiGetTreeResult {
  screen: {
    width: number;
    height: number;
    unit: "px" | "pt";      // Android: "px", iOS: "pt"
    scale: number;
    rotation: 0 | 90 | 180 | 270;
    windowOrigin?: { x: number; y: number }; // 分屏/小窗时相对屏幕原点偏移
  };
  roots: RawNode[];         // 按窗口 zOrder 从低到高排列，最后一项为最顶层窗口
  pages?: PageNode[];       // 可选：页面控制器层级（Android: Activity/Fragment；iOS: UIViewController），与 View 树解耦但共用 NodeRegistry 编号
  maxLocalId?: number;      // 可选：SDK 本次快照已分配的最大本地 id，供 mused 精确推进 RefSpace 上界（不依赖从响应树反推）
  truncated?: boolean;      // 预留字段：启用遍历时间预算并发生截断时为 true（当前默认不截断）
}

interface PageNode {
  id: number;               // 快照内编号（经 NodeRegistry 分配，mused 换算为 @ref，可用于 props / script.eval / source.resolve）
  className: string;        // 完整类名
  simpleName: string;       // 简短类名（自带平台语义，如 MainActivity / HomeFragment / HomeViewController）
  rootId?: number;          // 对应的根 View 节点 id（DecorView / Fragment.view / VC.view），用于标定 View 子树归属
  children?: PageNode[];    // 嵌套子页面（子 Fragment / childViewControllers）
}

interface RawNode {
  id: number;               // 快照内编号（从 1 开始）；mused 换算为全局 @ref 后对外展示，见 §4.4
  className: string;        // 完整类名，如 androidx.appcompat.widget.AppCompatTextView
  simpleName: string;       // 简短类名或虚拟节点类型，如 TextView / CouponCardView / Compose.Button
  role?: string;            // 仅框架显式声明的无障碍 / Compose 语义角色，不强行推断
  text?: string;            // 节点自身渲染的文字（含输入框当前内容），见 §4.3 字段规则
  label?: string;           // 开发者显式设置的无障碍文字；与 text 相同时省略
  hint?: string;            // 内容为空时的占位提示
  value?: string;           // 非文字控件的当前值（滑块、进度、开关状态描述）
  testId?: string;          // 开发者设置的稳定标识：Android resource 名 / Compose testTag / iOS accessibilityIdentifier
  bounds: { x: number; y: number; width: number; height: number }; // 平台原生坐标（屏幕系）
  state: {
    enabled: boolean;
    checked?: boolean;
    selected?: boolean;
    focused?: boolean;
    scrollable?: boolean;
  };
  visibility?:              // 省略表示正常可见（无额外 state.visible 字段，避免语义重叠）
    | { kind: "hidden" }
    | { kind: "offscreen"; direction?: "above" | "below" | "left" | "right" }
    | { kind: "blocked"; byId: number; byName: string; inferred?: boolean };
  actions: ("click" | "longClick" | "setText" | "scroll")[];
  origin: string;           // 节点所属 UI 框架/渲染层：view / uikit / compose / a11y / <provider.id>（仅用于标识框架边界）
  source?: string;          // 可选：元数据提取来源（adapter:<Name> / heuristic）；默认内置描述器时省略，不参与框架边界判定
  ext?: Record<string, JsonValue>; // 显式递归 JsonValue，保证 Kotlin/Swift codegen 可序列化
  children?: RawNode[];
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
```

## 4. SDK 侧实现细节

### 4.1 主线程调度与取消
- UI 树读取在主线程同步执行（View / Compose `SemanticsOwner` 均非线程安全）；JSON 序列化（`toJson()`）与 Socket 传输放在主线程外的工作线程，将主线程占用压到最低（正常页面仅数毫秒）。
- App 不在前台时直接返回 `APP_NOT_FOREGROUND`。
- **无 150ms 软截断 + 2s 防 ANR 硬上限**：默认不做遍历软截断，确保输出完整准确；外层 `MainThread.runBlocking` 设 `2s` 硬上限，并与 `SnapshotContext.isActive()`（同时检查 RPC `RequestCancellation`）联动——超时即跳过未启动任务或协作中止正在运行的遍历并返回 `TIMEOUT` 错误（不返回残缺树，防止拖入 5s ANR）。**SPI 契约要求所有 `NodeProvider` 在遍历循环中检查 `ctx.isActive()`**，确保协作中止生效。协议字段 `truncated` 预留供后续按需开启。

### 4.2 多窗口采集顺序与坐标系
- **Android**：
  - 通过成熟纯 Java hidden API bypass 库（如 `AndroidHiddenApiBypass`，无 native `.so`）读 `WindowManagerGlobal.mViews` 获取当前进程全部活跃窗口根 View（Activity `DecorView`、`Dialog`、`BottomSheetDialog`、`PopupWindow` 的 `PopupDecorView`），过滤非 `VISIBLE`（`GONE` / `INVISIBLE`）、宽高 `<= 0` 或尚未 attach 的窗口；若极端 ROM 反射失效，自动降级为 `ActivityLifecycleCallbacks` 追踪的当前顶层 Activity 窗口。
  - **窗口层级排序**：不假设 `mViews` 添加顺序等同 WMS 层级；按 `WindowManager.LayoutParams.type` 的系统层级为主序、`mViews` 原始顺序为稳定次序排列（从低到高）。
  - **预扫窗口元数据 + 低到高遍历**：遍历前先 $O(\text{窗口数})$ 预扫一遍 `windowRoots`，算出各窗口的 `windowFrame`、模态遮挡关系以及非模态上层窗口的跨窗口 `OverlayBlocker`（**预扫阶段不得调用 `registry.idFor`，`modalBlocker` 与 `OverlayBlocker` 均采用惰性 `resolveId(registry)`**），再按 zOrder **从低到高**依次遍历窗口，既拿到完整跨窗口遮挡，又保证底层主窗口根恒为 `@1`。
  - **分屏 / 小窗坐标**：每个窗口以 `screenRect ∩ windowFrame` 作为初始 `clipRect`；当主应用窗口相对屏幕原点存在偏移时，填充 `screen.windowOrigin`。
- **iOS**：遍历前台活跃 `UIWindowScene.windows`，过滤 `isHidden == true` 与 `alpha < 0.01` 的窗口，按 `windowLevel` 升序排列；软键盘区域额外通过 `UIKeyboardWillChangeFrameNotification` 记录（适配 iOS 16+ 独立进程键盘）。

### 4.3 `NodeProvider` 与节点描述
- 窗口根与任意子树统一走 Provider 优先级分发链（高优外部 `NodeProvider` → 默认宿主 `ViewProvider` / `UIKitProvider`）；遇到 `claims(host) == true`（如 `AndroidComposeView`）时，将该子树连同外层 `TraversalContext` 交给对应 Provider 产出。
- 单个 View / UIView 的语义字段提取按优先级取第一个命中（命中后保持 `origin = "view"` / `"uikit"` 不变，仅按需记录 `source`）：
  1. `NodeAdapter<T>`（自动发现的外部 debug 适配器，设 `source: "adapter:<Name>"`；若通过 `children()` 产出非 View 虚拟子对象，须提供稳定身份并经 `NodeHandle` 挂入，见 §4.7）
  2. 内置描述器（`TextView`、`EditText`、`CompoundButton`、`RecyclerView`、`UILabel`、`UIButton`、`UITextField`、`UISwitch`、`UIScrollView` 等，`source` 省略）
  3. 无障碍语义（仅未命中 `NodeAdapter` 时触发）：
     - 普通 View 语义兜底（只补空缺字段，不覆盖已提取值，且普通布局零开销）：`ProgressBar` / `SeekBar` 读 `progress/max` 作 `value`；API 30+ `stateDescription` 作 `value`；带 `AccessibilityDelegate` 的 View 调 `createAccessibilityNodeInfo()` 补齐缺失的 `text`、`value`（`stateDescription` / `rangeInfo`）、`label`、`checked`、`actions`。
     - 虚拟子节点：Android `View.accessibilityNodeProvider`（如 `ExploreByTouchHelper`、合规自绘控件）自动展开虚拟子树，标 `origin: "a11y"`，由 `NodeRegistry` 在当前快照内按稳定 key 绑定轻量 `NodeHandle`；iOS 对应 `accessibilityElements`。
  4. 启发式反射（默认关闭，显式开启时设 `source: "heuristic"`）
- **显示名称 `simpleName`**：
  - View / UIKit：取 `simpleName`（匿名内部类回退到父类短名）。
  - Compose 虚拟节点：有显式 `SemanticsProperties.Role` 时用 `Compose.<Role>`（如 `Compose.Button`），否则用 `ComposeNode`。
- **文本类字段规则**：每个字段只取节点**自身**的值，不取子孙、不取系统自动推导值。

  | 字段 | Android View | Compose（读**未合并**语义树） | iOS UIKit |
  |---|---|---|---|
  | `text` | `TextView.getText()`（含 `EditText` 输入内容） | `Text`；输入框取 `EditableText` | `UILabel.text`、按钮标题、`UITextField.text` / `UITextView.text` |
  | `hint` | `TextView.getHint()` | 无对应语义（placeholder 本身是子 `Text` 节点，以子节点 `text` 出现） | `UITextField.placeholder` |
  | `label` | `contentDescription` | `ContentDescription` | `accessibilityLabel`；与 `text` 相同时视为系统推导，不输出 |
  | `value` | 滑块 / 进度等控件值、`stateDescription` | `StateDescription`、`ProgressBarRangeInfo` | `accessibilityValue` |
  | `testId` | resource entry 名（不带包名前缀） | `TestTag` | `accessibilityIdentifier` |

  - Compose 不读合并语义树：合并树会把子 `Text` 的文字并到 `Button` 上，与 View 侧「不做单文本子孙上提」规则冲突。
  - 通用规则：`label` 与 `text` 完全相同时省略 `label`。
- **多框架混排**：见 §4.7（通过 `TraversalContext` 向下透传裁剪/透明/遮挡上下文、经 `snapshotChild` 双向回交统一分发链、虚拟节点统一经 `NodeHandle` 供后续交互与属性读取使用）。

### 4.4 `@ref` 编号（纯冻结快照 + 全局递增）

**纯冻结快照原则**：
- 每次完整 `muse tree` 拍一份全新的冻结快照（含完整未压缩树与 `pages`），分配一个严格闭合、全局递增且从不复用的 `@ref` 区间（例如快照 1：`@1…@80`，快照 2：`@81…@140`）。
- `muse tree @ref` 与 `muse find` **默认直接读取 `mused` 内存中当前这份冻结快照的缓存**，不向 SDK 发 `ui.getTree`，不续编任何新号，保证单一时间点一致性以及压缩/全量/子树视图 100% 一致。
  - 若 `muse tree @ref` 的 `@ref` 指向 `pages` 中的页面节点（`Activity` / `Fragment` / `UIViewController`），`mused` 直接解析其 `rootId` 对应的 View 子树返回（若 `rootId` 缺失或不在缓存树中，返回 `NOT_FOUND`）。
  - `muse find` 纯只读不破坏已有 `@ref`；仅在当前尚无快照时自动拍第一份快照再匹配。页面更新或交互后需看最新 UI 时，统一显式执行 `muse tree`。
- Agent 只能使用最新一份快照的 `@ref`；旧快照的编号一律返回 `STALE_REF`，防止跨快照误用。同快照内若宿主 App 自行异步刷新或复用了视图实例，属所有 UI 工具共性边界，由 M1.5 `isAlive()` 与点击 `hit` 观察兜底。

分两层实现：SDK 只管单次快照内的本地编号，`mused` 负责全局换算与快照缓存。

**SDK：`NodeRegistry`（快照内本地编号）**
- **单模式**：每次 `ui.getTree` 均调用 `beginSnapshot()` 清空映射，本地编号从 `1` 重新开始；协议无 `rootId` / `keepRefs` 续编状态。
- **映射**：SDK 为当前快照维护「本地编号 → 弱引用对象 / 轻量 `NodeHandle`」与「对象 → 本地编号」两张表，均为弱引用不阻止回收；按对象身份（identity）匹配，不使用 `equals()`。不再往 View / UIView 上挂载任何标记。
- **显式上界上报与读取时机**：必须在**所有窗口遍历、所有惰性 `OverlayBlocker.resolveId` 调用与 `PageCollector` 收集全部完成后**，最后一步读取 `NodeRegistry.maxIssuedId`（`nextId - 1`）写入 `UiGetTreeResult.maxLocalId`，不依赖 `mused` 仅凭返回树推断。
- **解析结果**（供 M1.5/M2 交互与属性命令使用）：
  - 编号在当前快照中存在且目标对象 / `NodeHandle.isAlive()` 仍有效：返回该目标。
  - 编号不存在，或对象已回收 / 已脱离窗口 / 虚拟节点已消失：`NOT_FOUND`。
  - 当前没有快照（如 App 重启后）：`STALE_REF`（兜底，正常情况下 `mused` 已先行拦截）。

**`mused`：全局换算与缓存**
- **状态**：按 App（`<deviceId>/<appId>`，不含 `pid`）维护 `nextRef`（下份快照起始编号，初始 `1`）与当前冻结快照记录 `{owner, base, maxLocal, snapshot}`。App 断开重连或崩溃重启时**保留 `nextRef`**、作废并清空当前快照，保证重启前后的编号不会撞上。
- **拍新快照**（完整 `tree`，或尚无快照时的首次 `find`）：发起采集前立即作废当前快照（fail-closed；即使因切后台或超时失败，旧 `@ref` 也返回 `STALE_REF`）。采集成功后设置 `base = nextRef`，`maxLocal = max(响应最大 localId, raw.maxLocalId ?? 0)`，对外 `@ref = base + localId - 1`，并推进 `nextRef = base + maxLocal`。
- **查当前快照**（`tree @ref`、`find`）：直接复用当前冻结快照缓存（`tree @ref` 复用当前 `snapshotId`，不产生重复缓存条目）。
- **解析 `@N`**：
  - 没有有效快照记录（App / `mused` 重启后未 `tree`；M1.5 起交互之后）：`STALE_REF`。
  - `N < base`（属于旧快照）：`STALE_REF`。
  - `N > base + maxLocal - 1`，或 `N` 在 `[base, base + maxLocal - 1]` 区间内但不在当前缓存树（例如仅被惰性分配未返回节点，或指向 `rootId` 缺失的页面节点）：`NOT_FOUND`（`kind: "node"`）。
  - 查当前快照缓存（`tree @ref`）或换算为 `localId = N - base + 1` 发给 SDK（M1.5/M2 交互与属性读取）。
- **已知边界**：`nextRef` 只存在 `mused` 内存中；`mused` 重启后所有快照失效且 `nextRef` 重置回 `1`，Agent 须先重新 `tree`，影响有限，暂不持久化。

**其他**
- **列表复用与重组**：无需监听 `ViewHolder` / Cell 复用或 Compose `LazyLayout` slot 复用。每份快照独立冻结；交互后作废旧快照，滚动/操作后重新 `tree`。
- **虚拟节点（Compose / 无障碍 / `NodeAdapter`）**：统一经 `NodeRegistry.idForVirtual(key)` 绑定轻量 `NodeHandle`（仅弱引用宿主 View + 稳定虚拟 key），供 M1.5/M2 校验存活、计算点击坐标、读取实时属性与执行语义动作。
- **内部稳定身份**：同一对象在不同快照中的 `@ref` 不同；M2 的 `diff` 依赖 SDK 内部按对象身份维护的不对外 id 对齐两份快照，输出时换成新快照编号。

### 4.5 三态可见性判定与坐标计算
`ViewProvider` 内部在 DFS 遍历中增量推进坐标（无矩阵变换时 $O(1)$ 累加 `left/top - scroll`，存在缩放/旋转等非单位矩阵变换时按矩阵映射四角求屏幕轴对齐包围盒），避免逐节点回溯父链调 `getLocationOnScreen`；跨框架挂载点（整页仅极少数）直接以挂载根 View 的屏幕坐标对齐基准，无需将 Android `Matrix` 泄漏进框架无关的 `TraversalContext`。

按 `hidden` → `offscreen` → `blocked` 顺序判定，互不混淆：

1. **`hidden`**（节点自身）：
   - Android：`visibility != VISIBLE`（`GONE` 或 `INVISIBLE`）、累计 `alpha < 0.01`、宽高 `<= 0`；
   - iOS：`isHidden == true`、累计 `alpha < 0.01`、宽高 `<= 0`。
   - `hidden` 子树无需继续计算 `offscreen` / `blocked`。
2. **`offscreen`**（裁剪与屏幕外）：
   - 每窗口初始 `clipRect = screenRect ∩ windowFrame`，沿途维护 `clipRect = clipRect ∩ 各级开启裁剪的父容器 bounds`；
   - 节点 `bounds ∩ clipRect` 为空则判为 `offscreen`，并相对于最近滚动容器或屏幕计算 `direction`（`above` / `below` / `left` / `right`）。
3. **`blocked`**（遮挡拦截）：
   - **模态窗口短路**：当上层窗口满足可触摸（无 `FLAG_NOT_TOUCHABLE`）、可聚焦（无 `FLAG_NOT_FOCUSABLE`）且非非模态（无 `FLAG_NOT_TOUCH_MODAL`）时（排除多窗口分屏下与目标窗口互不重叠的独立窗口），其下方窗口整体直接标记 `blocked`（`byId` 指向该上层窗口根），不再对下层逐个节点做命中测试；不依赖 `DecorView` 类名字符串匹配。
   - **非模态上层窗口的区域遮挡**：非模态但可触摸的上层窗口（如 `FLAG_NOT_TOUCH_MODAL` 浮层、非模态 `PopupWindow`）不触发整层短路，而是将其可见边界作为跨窗口 `OverlayBlocker` 传递给下层窗口参与节点级遮挡判定。
   - **单节点命中测试**（仅对非模态短路下的可见且可交互节点计算）：
     - **iOS**：对候选节点的采样中心点按 zOrder **从高到低遍历全部可见窗口**调用 `hitTest(_:with:)`，取首个非 `nil` 返回视图；若不是自身或其子孙，标记 `blocked(byId, byName, inferred: false)`。
     - **Android**：结合上层兄弟/跨窗口的 Z 值、**经父裁剪后的 `OverlayBlocker.bounds`（`bounds ∩ clipRect`）** 覆盖关系与触摸消费能力（`clickable` / `longClickable` / `OnTouchListener`，**不含 `focusable`**）推断拦截者，标记 `blocked(byId, byName, inferred: true)`。
   - 透明但会消费触摸的 Android View 本身是 `hidden`，仍可作为其他节点的 `byId` 拦截者。
   - **Android 静态推断已知边界**：`tree` 阶段采用目标中心点启发式（避免角标/FAB 擦边大面积误报）；不静态预测自定义 `ViewGroup.onInterceptTouchEvent` 逻辑，不强行反射 `protected` 的 `getChildDrawingOrder`，也无法捕获 Compose 中仅用 `Modifier.pointerInput`（无语义节点）实现的遮罩蒙层。以上均通过 `blocked?`（`inferred: true`）提示，并由 M1.5 `getTapPoint` 可见面积裁切与真实点击触摸观察兜底。

### 4.6 页面归属采集（`pages`）
- **不混入 UI 节点树**：页面控制器（Android `Activity` / `Fragment`，iOS `UIViewController`）没有屏幕几何（`bounds` / `clip` / `blocked`），不进入 `ViewProvider` / `UIKitProvider` 遍历，避免污染可见性与遮挡计算。
- **独立 `pages` 字段 + 共用 `NodeRegistry`**：由 `UiModule` 在采集窗口时一并收集页面控制器层级，通过 `NodeRegistry.idFor(...)` 分配快照内编号，并记录各自对应的根 View 编号 `rootId`（`DecorView` / `Fragment.view` / `UIViewController.view`）。多窗口或模态弹出页作为 `pages` 的多个顶层项。
- **Provider 贡献页面**：异构框架内的页面概念（如 Flutter `Navigator` 的 `Route`）由对应 Provider 随子树一并上报（§4.7 第 5 点 `AsyncSubtree.pages`），`UiModule` 将其作为宿主页面控制器（如承载 `FlutterView` 的 `Activity`）的子页面合并进 `pages`，`rootId` 指向该 Route 在节点树中的根节点；同样经 `NodeRegistry` 分配编号。
- **用途**：Agent 既可通过 `root=@ref` 直接看出任意 View 子树归属哪个页面，也可直接对页面控制器自身的 `@ref` 调用 `props`、`script.eval`（查 `ViewModel`/字段）或 `source.resolve`。

### 4.7 多框架混排机制（M1.2）

为支持任意层数的异构框架互嵌（如 `View → Compose → AndroidView → CustomProvider → View`），且后续新增框架（Compose / 自研渲染 / Flutter / WebView）无需大改内核与 `mused`，SDK 侧采用**统一分发 + 框架无关遍历上下文 + 句柄化虚拟节点**模型：

1. **不可变遍历上下文 `TraversalContext`（框架无关）**
   - 随 `NodeProvider.snapshot(mount, ctx, traversal)` 向下传递，**覆盖窗口根与所有子节点**（纯冻结快照下 `tree @ref` 直接查 `mused` 缓存，SDK 无需维护脆弱的“单节点沿父链反推上下文”路径）：
     - `screenRect`、`clipRect`（已含窗口 frame 与祖先裁剪）、`scrollBounds`、`accumulatedAlpha`、`modalBlocker`：保证内嵌异构子树正确计算 `hidden` / `offscreen` / `blocked`，与宿主保持同一屏幕坐标系；
     - `overlayBlockers: List<OverlayBlocker>`：框架无关的遮挡项（缓存**裁剪后的屏幕 `bounds`**、`byName` 与惰性 `resolveId(registry)`），不绑定 `android.view.View`，既支持跨框架互遮，也支持非模态上层窗口跨窗口遮挡，并消除重复坐标查询；
     - `snapshotChild(child: Any, traversal: TraversalContext): RawNode?`：**统一分发与回交入口**，窗口根与子节点均经由完整 Provider 优先级链路由（先匹配高优 `NodeProvider`，未命中再交默认宿主 `ViewProvider`）。异构框架内再嵌原生视图（如 Compose `AndroidView`、Flutter `PlatformView`）或嵌套另一框架时，直接调 `snapshotChild` 递归路由，不重复实现遍历。
2. **跨框架边界识别（`mused` 零硬编码）**
   - 每个 `NodeProvider` 为自身产出的节点打标独立框架层 `origin`（`view` / `uikit` / `compose` / `a11y` / `flutter` / `webview` / `<provider.id>`）；元数据提取来源（`adapter:<Name>` / `heuristic`）放入独立字段 `source`，不覆盖 `origin`。其中 `a11y` 虚拟子树作为独立于原生 `View` 的虚拟节点层，首次进入时保留挂载边界，虚拟子树内部同源纯容器仍正常折叠。
   - `mused` 压缩时通过 `parentOrigin !== node.origin` 自动识别所有跨框架挂载点并保留，同框架内部纯布局节点（即便命中 `NodeAdapter`）照常走统一压缩规则（§5.2），新增框架无需改 `mused`。
3. **虚拟节点与 `NodeHandle` 统一抽象（移除 `NodeProvider.resolve` 死接口）**
   - 所有非原生视图节点（Compose 语义节点、`AccessibilityNodeProvider` 虚拟节点、外部 Provider 虚拟控件，以及 `NodeAdapter.children()` 产出的非 View 虚拟对象）均经 `NodeRegistry.idForVirtual(key)` 绑定轻量 `NodeHandle`（仅持宿主 View 弱引用 + 稳定虚拟 key/引用）。
   - `NodeAdapter.children()` SPI 契约明示：返回的非 View 虚拟对象需在快照生命周期内具备稳定身份（或提供稳定 key），避免临时 DTO 在采集后被 GC 回收导致后续 `props` / `eval` 报 `NOT_FOUND`。
   - `NodeHandle` 保持极简：只承载 `target`（弱引用）与 `isAlive(): Boolean`（后续 M1.5/M2 逐步扩展 `getBounds` / `readProps` / `perform`），不再要求每个框架实现“从单个虚拟节点反推父链重采子树”。
4. **Android Compose 落地要点（`mobileuse-compose`）**
   - 独立 debug 产物，通过 `compileOnly` 依赖 `androidx.compose.ui:ui`（不锁宿主版本），经 `META-INF/services` 自动发现（`priority = 100`）。
   - 仅认领 `AndroidComposeView`（实现公开接口 `RootForTest`，免私有反射读取 `semanticsOwner.unmergedRootSemanticsNode`）；外层 `ComposeView` / `AbstractComposeView` 作为普通 View 容器在压缩时折叠，由内层 `AndroidComposeView` 触发唯一的 `view → compose` 边界保留。
   - **三态可见性与坐标规格**：
     - 坐标与内部裁剪（统一窗口原点口径）：以宿主窗口根 `windowRoot` 的屏幕坐标作为唯一偏移基准——裁剪后可见矩形取 `node.boundsInWindow` 叠加窗口屏幕原点（天然包含 Compose 内部 `LazyColumn` / `verticalScroll` / `Modifier.clip` 裁剪与宿主平移/缩放/旋转变换）；未裁剪布局矩形优先通过公开 `node.layoutInfo.coordinates`（`LayoutCoordinates.localToWindow`）将节点四角映射到窗口坐标求轴对齐包围盒（叠加同一窗口屏幕原点），若 `coordinates` 未挂载/不可用则退回 `node.positionInWindow` + `node.size` 叠加窗口屏幕原点（此时宿主带缩放/旋转时未裁剪 `bounds` 仅作近似）。未裁剪矩形用于 `bounds`、`offscreen` 方向计算及 `AndroidView` 匹配，保证与 `offscreen` / `blocked` 共用同一窗口坐标基准。
     - `hidden`：`traversal.accumulatedAlpha < 0.01f` 或自身未裁剪布局尺寸 `node.size.width <= 0 || node.size.height <= 0`（不把 `SemanticsProperties.InvisibleToUser` / `HideFromAccessibility` 判为 `hidden`，该属性仅表示对无障碍服务隐藏而非视觉不可见；纯 `Modifier.alpha(0f)` 在语义树不可见，属已知边界）。
     - `offscreen`：Compose 自身裁剪后矩形（`boundsInWindow` 叠窗口原点）为空，或其与外层 `traversal.clipRect`（含屏幕、窗口与 View 祖先裁剪）交集为空即判 `offscreen`；方向用未裁剪矩形相对最近滚动容器（含 Compose 自身带 `VerticalScrollAxisRange` / `HorizontalScrollAxisRange` 的节点）或 `clipRect` 计算。
     - `blocked`：透传外层 `modalBlocker`；其余可交互节点结合外层 `traversal.overlayBlockers` 与 Compose 同级高绘制序可交互节点（裁剪后屏幕矩形）做中心点推断（`inferred: true`）。
   - **双向回交 `AndroidView`（零 internal API）**：不依赖 Compose 内部的 `LayoutNode.interopViewFactoryHolder`。`AndroidComposeView` 本身是 `ViewGroup`，采集时通过公开 `ViewGroup` API 收集其下挂载的原生 interop 子 View 及其完整布局屏幕矩形；遍历 `SemanticsNode` 树时以**未裁剪屏幕矩形**（容忍 1~2px 取整误差、去重已消费 holder）匹配并通过 `traversal.snapshotChild(interopView, childTraversal)` 挂回对应语义节点（避免部分滚出视口时裁剪矩形缩小导致失配）；未匹配到的残留 interop 子 View 兜底挂在 `AndroidComposeView` 根节点下，确保绝不漏节点。
5. **异步挂载点：两阶段采集（WebView / Flutter）**
   - **适用范围**：子树数据不在 Android 主线程 / JVM 内、只能发消息后等待回复的框架——Flutter（UI 树在 Dart isolate，经 MethodChannel 获取）、WebView（DOM 在渲染进程，经 `evaluateJavascript` 获取）。Compose 与 View 同处主线程，仍走同步 `snapshot`，不受影响。拼接发生在 **SDK 内**（不在 `mused` 做多源合并），`mused`、协议、压缩与 YAML 均不感知。
   - **SPI**：异步 Provider 在同步 SPI 之上追加一个方法，`snapshot()` 只产出挂载点占位：
     ```kotlin
     interface AsyncNodeProvider : NodeProvider {
       // 阶段 1 由 snapshot() 返回挂载点自身节点（origin 仍为宿主框架，children 留空）并登记 PendingMount
       // 阶段 2 在主线程之外等待结果；回调在主线程投递
       fun snapshotAsync(mount: Any, mountCtx: MountContext, ctx: SnapshotContext, done: (AsyncSubtree) -> Unit)
     }
     ```
     - `MountContext`：阶段 1 结束前由 `TraversalContext` 冻结成**可序列化**的值对象——挂载点屏幕矩形、`clipRect`、`accumulatedAlpha`、`scrollBounds`、`modalBlocker` 与 `overlayBlockers`（**惰性 `resolveId` 在冻结时立即求值为本地 id**，因为阶段 2 不能再访问宿主 View）。Provider 可按需把它换算到子框架自身坐标系后下发（如 Flutter 换算为 FlutterView 局部逻辑像素）。
     - `AsyncSubtree`：子框架返回的节点树，节点用子框架内的稳定 key 标识（如 Flutter Inspector `valueId`），尚未分配本地 id；`blocked.byId` 同样先用 key 表示；可选附带 `pages` 贡献（§4.6）与内嵌原生视图占位（如 Flutter `platformViewId`）。
   - **流程**（各阶段共享 §4.1 的 `2s` 总预算；只有阶段 1、3、4 占用主线程）：
     1. **阶段 1（主线程，同步）**：照常遍历全部窗口；遇到 `AsyncNodeProvider` 认领的挂载点，产出占位节点、冻结 `MountContext`、登记 `PendingMount`。遍历结束即**释放主线程**。
     2. **阶段 2（主线程空闲等待）**：对所有 `PendingMount` 并发调用 `snapshotAsync`，每个挂载点使用剩余预算作为独立超时。**等待期间不得阻塞主线程**——Flutter 3.29+ 默认合并 UI 线程与平台线程，MethodChannel 回复也经主线程消息循环投递，阻塞等待即死锁。
     3. **回填（主线程，同步）**：逐个把 `AsyncSubtree` 挂到占位节点的 `children`；按 key 调 `NodeRegistry.idForVirtual(key)` 分配本地 id（`NodeRegistry` 非线程安全，只在主线程写），同时把 `blocked.byId` 的 key 换成 id；坐标由 Provider 换算回屏幕物理像素。
     4. **内嵌原生视图（主线程，同步）**：`AsyncSubtree` 中的原生视图占位（如 Flutter `platformViewId`）由 Provider 解析为真实 View 后调 `traversal.snapshotChild(...)` 挂回；若因此又遇到新的异步挂载点，重复阶段 2~4，直到没有待处理挂载点或预算耗尽。
     5. 全部完成后才合并 `pages` 贡献并读取 `NodeRegistry.maxIssuedId` 写入 `maxLocalId`（§4.4 的“最后一步”顺延到这里）。
   - **超时与取消**：任一挂载点超时或报错，整份快照返回 `TIMEOUT`，不返回残缺树（与 §4.1 一致）；RPC 取消或 `SnapshotContext.isActive() == false` 时放弃所有未完成的 `snapshotAsync`。
   - **已知边界**：异步子树比阶段 1 的原生树晚若干毫秒到一帧采集，快照不再严格处于同一时间点；交互后统一重新 `tree`，不额外处理。
   - 不改动 `ViewProvider`、`ComposeProvider`、`mused` 与协议。
6. **Flutter 落地要点（`FlutterProvider`，未开始）**
   - 设计依据与讨论过程见 [design/flutter.md](../design/flutter.md)。
   - **两半结构**：Kotlin 半边（SDK 内）认领 `io.flutter.embedding.android.FlutterView`，提供 `MountContext` 并负责坐标换算、回填与 `PlatformView` 回交；Dart 半边（App 内的 pub 包 `mobileuse_flutter`）遍历 Flutter 树并产出 `AsyncSubtree`。两半经 MethodChannel 通信，走本节第 5 点两阶段采集。
   - **数据源**（均在 Dart isolate 进程内调用，不经 VM Service）：
     - 结构与类型名：`WidgetInspectorService.instance.getRootWidgetSummaryTree(group)`（即 Inspector 摘要树）；`toObject(valueId, group)` 取回 `Element`。一个 Inspector 对象组对应一份冻结快照，拍新快照时 `disposeGroup` 释放上一组。
     - 几何：`Element` 向下找到首个 `RenderBox`，用 `getTransformTo(null)` 映射 `paintBounds` 得到 FlutterView 局部逻辑像素矩形；Kotlin 半边乘 `devicePixelRatio` 并叠加挂载点屏幕原点。
     - 遮挡：照搬 flutter_driver `hitTestable()` 的做法，在节点中心点调 `WidgetsBinding.instance.hitTestInView`，命中路径不含自身 `RenderObject` 即 `blocked`，`byId` 取命中路径首个可映射到已编号节点的对象，`inferred: false`。外层 `MountContext.modalBlocker` / `overlayBlockers` 照常透传。
     - 语义字段与动作：读节点自身语义（`actions`、`enabled`、`checked`、`label`、`value`、`identifier`）；`text` 取 `RenderParagraph` 文本或 `EditableText` 的 `controller.text`。
   - **字段映射**：`simpleName` / `className` = `widgetRuntimeType`；`testId` 优先 `Semantics.identifier`，其次 `ValueKey<String>`；`origin = "flutter"`；Widget 创建位置写入 `ext.flutter.creationLocation`（供后续 `source.resolve`）。按 Widget 树逐节点输出，不读合并语义树，因此与 §4.3「不做文本子孙上提」规则一致。
   - **前提与已知边界**：
     - App 需加 `mobileuse_flutter` 依赖并在 `main()` 中初始化（可限 `kDebugMode`）；Dart 代码无法像 Android 那样经 JVMTI 免集成注入。
     - 摘要树与 Widget 类型名依赖 `--track-widget-creation`，默认仅 debug 构建开启；当前只支持 debug。
     - 初始化时即开启语义树（`ensureSemantics()` 句柄随 SDK 生命周期持有）；**不得在 `snapshotAsync` 内临时开启**，语义树要等下一帧才生成。
     - 懒加载列表（`ListView.builder` 等）只统计已构建的子项，与 §5.2 第 3 条同口径。
     - iOS 侧 Kotlin 半边对应 Swift 实现，随 M3 落地；Dart 半边两端共用。

## 5. `mused` 侧压缩算法与裸 YAML 序列化

### 5.1 快照缓存
- 每次完整 `muse tree`（以及尚无快照时的首次 `find`）成功后，将完整未压缩树连同 `pages` 和采集时间戳存入该 App 的内存环形缓存，分配递增短 ID（`snap_01`、`snap_02`…）。
- `muse tree @ref` 直接从当前最新快照缓存中切出对应子树视图并复用同一 `snapshotId`，不产生重复缓存项；每份缓存快照都是严格的单一时间点全量树，M2 `muse diff <snapshotId>` 直接全量比对。
- 每个 App 默认保留最近 **20** 份快照，超限按 FIFO 淘汰；App 断连或重启时清空。

### 5.2 压缩归约规则（未传 `--full` 时执行）
压缩**只影响显示**：每个节点都有 `@ref`，同一份快照内压缩模式与 `--full` 模式下同一节点的 `@ref` 相同，`find`/`props`/`locate`/`eval` 对被压缩掉的节点同样可用。采用**单遍后序遍历**（先压缩折叠，再按 `--depth N` 截断，避免深层布局包装层先被 depth 切掉导致底层按钮消失）；**不做单文本子孙上提**，严格保留真实节点层级：

1. **显式根强制保留**：若用户指定了 `muse tree @ref`，该根节点无论是否纯布局或 `hidden` 均强制保留。
2. **丢弃 `hidden` 节点**：不输出，向最近保留父节点累加 `hiddenCount`（透明拦截者不强制在压缩树中展开，遮挡标记里的 `@30 (SimpleName)` 已足够，`--full` 模式包含它）。
3. **丢弃 `offscreen` 节点**：不输出，在滚动容器上按方向累加 `aboveCount` / `belowCount` / `leftCount` / `rightCount`（非滚动容器累加 `offscreenCount`；仅统计当前已挂载到视图树的离屏子节点，不等同列表 Adapter / Lazy 数据总量）。
4. **整层 `blocked` 折叠**：由 §4.5 模态窗口短路整层标记为 `blocked` 的窗口/容器，折叠为单行摘要：`<simpleName> @<id> [blocked[?] by @<byId>, +<N> nodes]`（`N` 为被折叠的压缩前可见节点数）。
5. **节点保留条件**（满足任一即保留）：
   - 可交互：`actions` 非空；
   - 带信息：`text` / `label` / `hint` / `value` 非空（空字符串 `""` 不算）；`testId` 单独存在不算（大量布局容器带 resource id，算入会让折叠失效），可用 `find --id` 定位；
   - 结构性：窗口根、滚动容器（`state.scrollable`）、弹窗、Tab、外部 `NodeProvider` 挂载点（通过节点与父节点的 `origin` 切换自动识别，同框架内部纯布局节点照常走统一压缩）、被 `pages` 中 `rootId` 引用的页面锚点（保证 `root=@ref` 在压缩树中始终可对应）；
   - 单个被遮挡的可见节点（保留并附 `blocked[?] by @<byId> (<byName>)`）。
6. **折叠纯布局包装层**：不满足保留条件的节点移除自身，将其保留子节点上提到父级，并向父级累加 `foldedCount`。
7. **`--depth N` 截断**：窗口根（或显式 `@ref` 根）深度为 `1`（`N >= 1`），在压缩后的树上限制深度，被截断的保留后代在父节点标注 `+<N> deeper`。

**渐进展开建议**（需要查看被压缩内容时，从小到大取，避免一上来拉全量）：
1. `muse find` 按文字、类名或 `testId` 定位，再用 `muse props @ref`；
2. `muse tree @ref --full` 只展开目标子树的全量；
3. `muse tree --full` 拉整棵树全量。

### 5.3 裸 YAML 序列化规范
要求产出 **100% 合法 YAML 1.2**（使用标准 YAML 序列化库生成，不手写易漏的黑名单转义），同时不包含 `app` 与任何坐标：

- **顶层结构**：固定为 `snapshotId`、`pages`（仅 SDK 返回页面信息时输出，树形展示页面控制器的 `@ref` 及 `root=@ref` 锚点）、`truncated`（预留，当前默认不输出）与 `tree`。
- **文本长度截断**：为省 token 并彻底规避 YAML 1.2 隐式键 1024 字符上限，树输出中的单个文本字段（`text`、`value`、`label`、`hint`、`testId`）超过 **160 字符**时自动截断为 `前160字…(len=N)`；完整全文通过 `muse props @ref` 获取。
- **节点键格式**：`<simpleName> @<id>[ [<meta>]]`，由 YAML 序列化库自动处理混淆类名（如 `$` 开头）或特殊字符引号转义。
  - `<meta>` 字段按固定顺序输出（保证金样稳定）：
    1. `role=<role>`（仅 `role` 非空且与 `simpleName` 不同时）
    2. `id="<testId>"`
    3. `label="<label>"`（与 `text` 相同时已在 SDK 侧省略）
    4. `hint="<hint>"`
    5. `text="<text>"`（仅有子节点的容器自身带文字时，见下方放置规则）
    6. 状态标签：`disabled`（仅 `enabled == false` 时）、`checked`、`selected`、`focused`；`--full` 模式下额外输出 `hidden` / `offscreen`
    7. 动作标签：`click`、`longClick`、`setText`、`scroll`
    8. 遮挡标签：`blocked by @30 (MaskView)`（Android 推断时加 `?`：`blocked? by @30 (MaskView)`）
    9. 折叠统计：`+N folded`、`+N hidden`、`+N below`、`+N above`、`+N left`、`+N right`、`+N offscreen`、`+N deeper`、`+N nodes`
- **文本放置规则**：
  - **无子节点且有展示文本**（非空 `text`，其次 `value`）：输出为键值映射 `<key>: "<escaped>"`，文本放入标准双引号字符串。`label` / `hint` / `testId` 永远只出现在 `<meta>` 中，不作为冒号后的值，保证四类文本可区分。
  - **无子节点且无文本**：输出为纯字符串列表项 `- <key>`。
  - **有子节点**：输出为映射 `- <key>:` 并在下级缩进输出子节点；若容器自身也有非空文本，写入 `<meta>` 的 `text="..."`。

**输出示例**：

```yaml
snapshotId: snap_01
pages:
  - MainActivity @31 [root=@1]:
      - HomeFragment @32 [root=@4]
tree:
  - DecorView @1:
      - ImageButton @2 [id="back_btn", label="返回", click]
      - EditText @3 [id="input_user", hint="用户名", focused, setText]: "alice"
      - LinearLayout @4 [click]:
          - TextView @5: "登录"
      - MaterialButton @6 [disabled, click]: "获取验证码"
      - RecyclerView @7 [scroll, +3 folded, +12 below]:
          - CouponCardView @8 [click]:
              - TextView @9: "价格: ¥99"
              - SwitchCompat @10 [checked, click]
      - TextView @11 [click, blocked? by @30 (DialogMaskView)]: "提交"
      - FrameLayout @12 [blocked? by @30, +42 nodes]
```

> **`--format json` 像素单位**：返回 JSON 时，若 SDK 上报 `screen.unit == "pt"`，`mused` 会按 `screen.scale` 将 `screen`（含 `width`、`height` 与可选 `windowOrigin`，并将 `unit` 置为 `"px"`）与 `tree[*].bounds` 同步换算为物理像素，保证两者单位自洽。

## 6. 错误码

| 错误码 | 触发场景 |
|---|---|
| `INVALID_ARGS` | 参数非法（如 `--depth 0`、`--format` 非法、`-d` 与 `--lock` 冲突） |
| `LOCK_REQUIRED` / `DEVICE_BUSY` | 未持锁或设备被其他 Agent 锁定 |
| `NOT_FOUND` | 指定的设备、App 或 `@ref` 不存在/已失效（`data.kind` 标明类型） |
| `STALE_REF` | `@ref` 不属于当前快照：来自旧快照，或当前没有有效快照（App / `mused` 重启后未执行 `tree`；M1.5 起交互后未重新 `tree`），需重新 `tree` |
| `UNSUPPORTED` | 目标 App 未声明 `ui.getTree` 能力 |
| `APP_NOT_FOREGROUND` | 目标 App 不在前台 |
| `TIMEOUT` | 主线程采集超时或连接超时 |
| `DISCONNECTED` | 采集过程中 App 断开或崩溃 |

## 7. 验收用例（金样测试）

1. **基础页面**：含 `EditText`、`LinearLayout[click]`、禁用按钮、开关的登录页，验证裸 YAML 合法（标准 YAML 解析器通过）且不含坐标。
2. **深层布局折叠 + `--depth`**：6 层无语义 `FrameLayout` 嵌套一个按钮，验证 `--depth 3` 仍能看到按钮且父节点标 `+N folded`。
3. **全局递增冻结快照**：首份快照根节点为 `@1`；第二次完整 `tree` 的最小编号大于第一份的最大编号；用第一份的编号 `tree @ref` 返回 `STALE_REF`；`tree @ref` 与 `find` 直接读当前快照缓存且不改变任何编号；App 重启后直接 `tree @<旧编号>` 返回 `STALE_REF`，重新 `tree` 后编号接着重启前继续递增；编号大于当前快照最大值返回 `NOT_FOUND`。
4. **弹窗遮罩与透明拦截**：弹窗覆盖底层页面时底层折叠为 `[blocked by @30, +N nodes]`；透明可点击 View 自身被省略记 `+1 hidden`，同时下层按钮标 `blocked? by @<transparentRef>`。
5. **文本字段分离**：同时带 `testId`、`contentDescription` 的图标按钮输出 `[id="…", label="…"]` 且无冒号值；`label` 与 `text` 相同时只输出 `text`。
6. **特殊文本安全性**：节点文本与 `hint` 含 `: `、`#tag`、双引号、换行、Emoji 时，输出仍能通过标准 YAML 解析。
7. **子树与全量模式**：`muse tree @7 --full` 返回完整未折叠子树，且同一节点 `@ref` 与压缩模式完全一致。
8. **混排框架（M1.2）**：View + `AndroidComposeView` 混排页面，Compose 节点按 `Compose.<Role>` / `ComposeNode` 正常挂入同一棵树。
