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
  D->>SDK: ui.getTree {rootId?, includeHidden: true, keepRefs?}
  SDK->>SDK: 主线程采集窗口 + NodeProvider + 可见性 + 分配整数 id
  SDK-->>D: {screen, roots[]}
  D->>D: 快照内编号 → 全局 @ref，存完整快照 → snapshotId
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
  rootId?: number;          // 快照内编号（mused 由 @ref 换算），仅采集该节点子树；省略则采集全部可见窗口
  includeHidden?: boolean;  // 默认 true，供 mused 统计 +N hidden 与 diff
  keepRefs?: boolean;       // true：沿用当前快照编号（新节点续编）；false/省略：开启新快照，快照内编号从 1 开始。传 rootId 时视为 true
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
  truncated?: boolean;      // 超出主线程时间预算被部分截断时为 true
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
  origin: string;           // view / uikit / compose / a11y / adapter:<Name> / heuristic
  ext?: Record<string, JsonValue>; // 显式递归 JsonValue，保证 Kotlin/Swift codegen 可序列化
  children?: RawNode[];
}

type JsonValue = string | number | boolean | null | JsonValue[] | { [k: string]: JsonValue };
```

## 4. SDK 侧实现细节

### 4.1 主线程调度与时间预算
- 采集在主线程同步执行（未来 WebView 等异步 Provider 走 `snapshotAsync` 并设独立截止时间）。
- App 不在前台时直接返回 `APP_NOT_FOREGROUND`。
- 单次树采集设软预算（默认 `150ms`，只计节点遍历，不含窗口查找），超过预算停止继续展开低优先分支并设 `truncated: true`，避免阻塞宿主 UI 造成 ANR / Watchdog。

### 4.2 多窗口采集顺序
- **Android**：通过成熟纯 Java hidden API bypass 库（如 `AndroidHiddenApiBypass`，无 native `.so`）读 `WindowManagerGlobal.mViews` 获取当前进程全部活跃窗口根 View（Activity `DecorView`、`Dialog`、`BottomSheetDialog`、`PopupWindow` 的 `PopupDecorView`），过滤非 `VISIBLE`（`GONE` / `INVISIBLE`）或尚未 attach 的窗口，按窗口数组顺序（即 zOrder 从低到高）排列；若极端 ROM 反射失效，自动降级为 `ActivityLifecycleCallbacks` 追踪的当前顶层 Activity 窗口。
- **iOS**：遍历前台活跃 `UIWindowScene.windows`，过滤 `isHidden == true` 与 `alpha < 0.01` 的窗口，按 `windowLevel` 升序排列；软键盘区域额外通过 `UIKeyboardWillChangeFrameNotification` 记录（适配 iOS 16+ 独立进程键盘）。

### 4.3 `NodeProvider` 与节点描述
- 默认宿主 Provider（`ViewProvider` / `UIKitProvider`）深度优先遍历；遇到任一更高优先级 Provider `claims(host) == true`（如 `AndroidComposeView`）时，将该子树交给对应 Provider 产出。
- 单个 View / UIView 的语义字段提取按优先级取第一个命中：
  1. `NodeAdapter<T>`（自动发现的外部 debug 适配器）
  2. 内置描述器（`TextView`、`EditText`、`CompoundButton`、`RecyclerView`、`UILabel`、`UIButton`、`UITextField`、`UISwitch`、`UIScrollView` 等）
  3. 无障碍语义（仅未命中 `NodeAdapter` 时触发）：
     - 普通 View 语义兜底（只补空缺字段，不覆盖已提取值，且普通布局零开销）：`ProgressBar` / `SeekBar` 读 `progress/max` 作 `value`；API 30+ `stateDescription` 作 `value`；带 `AccessibilityDelegate` 的 View 调 `createAccessibilityNodeInfo()` 补齐缺失的 `text`、`value`（`stateDescription` / `rangeInfo`）、`label`、`checked`、`actions`。
     - 虚拟子节点：Android `View.accessibilityNodeProvider`（如 `ExploreByTouchHelper`、合规自绘控件）自动展开虚拟子树，标 `origin: "a11y"`，由 `NodeRegistry` 在单次快照内按稳定 key 复用句柄；iOS 对应 `accessibilityElements`。
  4. 启发式反射（默认关闭，显式开启时标 `origin: "heuristic"`）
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
- **多框架混排**：见 §4.7（通过 `TraversalContext` 向下透传裁剪/透明/遮挡上下文、经 `snapshotChild` 双向回交统一分发链、虚拟节点统一经 `NodeHandle` 实时重采）。

### 4.4 `@ref` 编号（快照内编号 + 全局递增）
**每次完整 `tree` 开启一份新快照，`@ref` 在同一 App 上全局递增、从不复用**：第一份快照用 `@1…@80`，下一份从 `@81` 起。Agent 只能使用最新快照的编号；旧快照的编号一律返回 `STALE_REF`，不会被静默解释成新快照里的另一个节点。

分两层实现：SDK 只管快照内编号，`mused` 负责全局换算。

**SDK：`NodeRegistry`（快照内编号）**
- **快照边界**：
  - `ui.getTree` 不带 `rootId` 且 `keepRefs != true`（即完整 `tree`）时开启新快照：清空映射，快照内编号从 `1` 开始。
  - `tree @ref`（带 `rootId`）、`find`（`keepRefs: true`）沿用当前快照：已编号对象保持原号，新遇到的对象续编；尚无快照时 `find` 开启一份新快照。
- **映射**：SDK 为当前快照维护「编号 → 弱引用对象」与「对象 → 编号」两张表，均为弱引用不阻止回收；按对象身份（identity）匹配，不使用 `equals()`。不再往 View / UIView 上挂载任何标记。
- **解析结果**：
  - 编号在当前快照中存在且对象仍挂在界面上：返回该对象。
  - 编号不存在，或对象已回收 / 已脱离窗口：`NOT_FOUND`。
  - 当前没有快照（如 App 重启后）：`STALE_REF`（兜底，正常情况下 `mused` 已先行拦截）。

**`mused`：全局换算**
- **状态**：按 App（设备 + appId）维护 `nextRef`（下一份快照的起始编号，初始 `1`）与当前快照记录 `{base, maxLocal, valid}`。App 断开重连时**保留** `nextRef`、丢弃快照记录，保证 App 重启前后的编号不会撞上。
- **开新快照**（完整 `tree`，或尚无快照时的 `find`）：发起新的全量 `tree` 即作废当前快照（fail-closed；即使该次采集因切后台或超时失败，旧 `@ref` 也返回 `STALE_REF`）。采集成功后设置 `base = nextRef`，对外 `@ref = base + localId - 1`。
- **沿用快照**（`tree @ref`、`find`）：同样按 `base` 换算，新续编的节点更新 `maxLocal`；每次更新后 `nextRef = base + maxLocal`，下一份快照从未用过的编号开始。
- **解析 `@N`**：
  - 没有有效快照记录（App 重启后未 `tree`、`mused` 重启后未 `tree`；M1.5 起交互之后）：`STALE_REF`。
  - `N < base`（属于旧快照）：`STALE_REF`。
  - `N > base + maxLocal - 1`：`NOT_FOUND`。
  - 其余换算为 `localId = N - base + 1` 发给 SDK，由 SDK 判定 `NOT_FOUND`。
- **已知边界**：`nextRef` 只存在 `mused` 内存中；`mused` 重启后编号从 `@1` 重新开始，此前输出的旧编号可能与新快照重号。`mused` 重启本身会让所有快照记录失效，Agent 须先重新 `tree`，影响有限，暂不持久化。

**其他**
- **列表复用**：无需监听 `ViewHolder` / Cell 复用。每份快照按当前内容重新编号；交互作废旧编号，滚动后必须重新 `tree`。
- **虚拟节点（Compose / 无障碍，M1.2）**：Provider 自行把虚拟节点映射为对象键（如 `<composeViewId>:<semanticsNode.id>`），由 `NodeRegistry` 统一按快照编号；目标已从语义树消失时返回 `NOT_FOUND`。
- **内部稳定身份**：同一对象在不同快照中的 `@ref` 不同；M2 的 `diff` 依赖 SDK 内部按对象身份维护的不对外 id 对齐两份快照，输出时换成新快照编号。

### 4.5 三态可见性判定
按 `hidden` → `offscreen` → `blocked` 顺序判定，互不混淆：

1. **`hidden`**（节点自身）：
   - Android：`visibility != VISIBLE`（`GONE` 或 `INVISIBLE`）、累计 `alpha < 0.01`、宽高 `<= 0`；
   - iOS：`isHidden == true`、累计 `alpha < 0.01`、宽高 `<= 0`。
   - `hidden` 子树无需继续计算 `offscreen` / `blocked`。
2. **`offscreen`**（裁剪与屏幕外）：
   - 维护沿途裁剪矩形 `clipRect = screenRect ∩ 各级开启裁剪的父容器 bounds`；
   - 节点 `bounds ∩ clipRect` 为空则判为 `offscreen`，并相对于最近滚动容器或屏幕计算 `direction`（`above` / `below` / `left` / `right`）。
3. **`blocked`**（遮挡拦截）：
   - **模态窗口短路**：若存在上层模态窗口（全屏/带遮罩的 Dialog、Alert、BottomSheet），其下方窗口整体直接标记 `blocked`（`byId` 指向该上层窗口根或遮罩节点），不再对下层逐个节点做命中测试。
   - **单节点命中测试**（仅对非模态短路下的可见且可交互节点计算）：
     - **iOS**：对候选节点的采样中心点按 zOrder **从高到低遍历全部可见窗口**调用 `hitTest(_:with:)`，取首个非 `nil` 返回视图；若不是自身或其子孙，标记 `blocked(byId, byName, inferred: false)`。
     - **Android**：结合上层兄弟/窗口的 Z 值、`bounds` 覆盖关系与触摸消费能力（`clickable` / `focusable` / `OnTouchListener` / 模态窗口标志）推断拦截者，标记 `blocked(byId, byName, inferred: true)`。
   - 透明但会消费触摸的 Android View 本身是 `hidden`，仍可作为其他节点的 `byId` 拦截者。

### 4.6 页面归属采集（`pages`）
- **不混入 UI 节点树**：页面控制器（Android `Activity` / `Fragment`，iOS `UIViewController`）没有屏幕几何（`bounds` / `clip` / `blocked`），不进入 `ViewProvider` / `UIKitProvider` 遍历，避免污染可见性与遮挡计算。
- **独立 `pages` 字段 + 共用 `NodeRegistry`**：由 `UiModule` 在采集窗口时一并收集页面控制器层级，通过 `NodeRegistry.idFor(...)` 分配快照内编号，并记录各自对应的根 View 编号 `rootId`（`DecorView` / `Fragment.view` / `UIViewController.view`）。多窗口或模态弹出页作为 `pages` 的多个顶层项。
- **用途**：Agent 既可通过 `root=@ref` 直接看出任意 View 子树归属哪个页面，也可直接对页面控制器自身的 `@ref` 调用 `props`、`script.eval`（查 `ViewModel`/字段）或 `source.resolve`。

### 4.7 多框架混排机制（M1.2）

为支持任意层数的异构框架互嵌（如 `View → Compose → AndroidView → CustomProvider → View`），且后续新增框架（Compose / 自研渲染 / Flutter / WebView）无需大改内核与 `mused`，SDK 侧采用**统一分发 + 框架无关遍历上下文 + 句柄化虚拟节点**模型：

1. **不可变遍历上下文 `TraversalContext`（框架无关）**
   - 随 `NodeProvider.snapshot(mount, ctx, traversal)` 向下传递：
     - `screenRect`、`clipRect`、`scrollBounds`、`accumulatedAlpha`、`modalBlocker`：保证内嵌异构子树正确计算 `hidden` / `offscreen` / `blocked`，与宿主保持同一屏幕坐标系；
     - `overlayBlockers: List<OverlayBlocker>`：抽象为框架无关的遮挡项（提供屏幕 `bounds`、`byName` 与惰性 `resolveId(registry)`），不绑定 `android.view.View`，使 View 蒙层与 Compose 蒙层可跨框架互相推断遮挡；
     - `snapshotChild(child: Any, traversal: TraversalContext): RawNode?`：**统一回交入口**，内部走完整 Provider 优先级分发链（先匹配高优 `NodeProvider`，未命中再交默认宿主 `ViewProvider`）。异构框架内再嵌原生视图（如 Compose `AndroidView`、Flutter `PlatformView`）或嵌套另一框架时，直接调 `snapshotChild` 递归路由，不重复实现遍历。
2. **跨框架边界识别（`mused` 零硬编码）**
   - 每个 `NodeProvider` 为自身产出的节点打标独立 `origin`（`view` / `uikit` / `compose` / `a11y` / `flutter` / `webview` 等）。
   - `mused` 压缩时通过 `parentOrigin !== node.origin` 自动识别所有跨框架挂载点并保留，同框架内部纯布局节点照常走统一压缩规则（§5.2），新增框架无需改 `mused`。
3. **虚拟节点与 `NodeHandle` 统一解析**
   - 非原生视图对象（Compose 语义节点、`AccessibilityNodeProvider` 虚拟节点、外部 Provider 虚拟控件）由对应 Provider 经 `NodeRegistry.idForVirtual(key)` 绑定轻量 `NodeHandle`（仅持宿主 View 弱引用 + 稳定虚拟 id）。
   - `NodeHandle` 提供 `isAlive(): Boolean` 与 `snapshot(ctx, traversal): RawNode?`：`UiModule` 处理 `tree @ref`（以及后续 `props` / `getTapPoint` / `perform`）时统一先走 `NodeHandle`，确保对任意虚拟节点拉子树时实时重采最新状态，对象脱离界面或从语义树消失时返回 `NOT_FOUND`。
4. **Android Compose 落地要点（`mobileuse-compose`）**
   - 独立 debug 产物，通过 `compileOnly` 依赖 `androidx.compose.ui:ui`（不锁宿主版本），经 `META-INF/services` 自动发现（`priority = 100`）。
   - 认领 `AndroidComposeView`（实现公开接口 `RootForTest`，免私有反射读取 `semanticsOwner.unmergedRootSemanticsNode`）；外层 `ComposeView` 作为普通 View 容器在压缩时折叠，由 `AndroidComposeView` 触发 `view → compose` 边界保留。
   - 坐标统一用 `boundsInRoot` 叠加 `hostView.getLocationOnScreen`；遇到挂载 `AndroidViewHolder` 的语义节点时，通过 `traversal.snapshotChild(holder, childTraversal)` 精确挂回原生 View 子树。
5. **异步框架演进路径（WebView / Flutter 跨进程）**
   - `WebView.evaluateJavascript`、Flutter 跨通道拉树等无法在主线程同步阻塞的框架，后续落地时在 `UiModule` 采用**两阶段采集**：主线程同步遍历时为异步挂载点留占位并记录其 `TraversalContext` → 并发触发 `snapshotAsync`（各自带独立超时）→ 回填对应位置并复用同一 `NodeRegistry`。该扩展不改动 `ViewProvider`、`ComposeProvider`、`mused` 与协议。

## 5. `mused` 侧压缩算法与裸 YAML 序列化

### 5.1 快照缓存
- 每次 `muse tree` 成功后，将完整树连同请求范围元数据（`rootId`）存入该 App 的内存环形缓存，分配递增短 ID（`snap_01`、`snap_02`…），供 `muse diff` 按相同范围比对。
- 每个 App 默认保留最近 **20** 份快照，超限按 FIFO 淘汰；App 断连或重启时清空。

### 5.2 压缩归约规则（未传 `--full` 时执行）
压缩**只影响显示**：每个节点都有 `@ref`，同一份快照内压缩模式与 `--full` 模式下同一节点的 `@ref` 相同，`find`/`props`/`locate`/`eval` 对被压缩掉的节点同样可用。采用**单遍后序遍历**（先压缩折叠，再按 `--depth N` 截断，避免深层布局包装层先被 depth 切掉导致底层按钮消失）；**不做单文本子孙上提**，严格保留真实节点层级：

1. **显式根强制保留**：若用户指定了 `muse tree @ref`，该根节点无论是否纯布局或 `hidden` 均强制保留。
2. **丢弃 `hidden` 节点**：不输出，向最近保留父节点累加 `hiddenCount`（透明拦截者不强制在压缩树中展开，遮挡标记里的 `@30 (SimpleName)` 已足够，`--full` 模式包含它）。
3. **丢弃 `offscreen` 节点**：不输出，在滚动容器上按方向累加 `aboveCount` / `belowCount` / `leftCount` / `rightCount`（非滚动容器累加 `offscreenCount`）。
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

- **顶层结构**：固定为 `snapshotId`、`pages`（仅 SDK 返回页面信息时输出，树形展示页面控制器的 `@ref` 及 `root=@ref` 锚点）、`truncated`（仅超预算为 `true` 时输出）与 `tree`。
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
  - MainActivity @1 [root=@3]:
      - HomeFragment @2 [root=@5]
tree:
  - DecorView @3:
      - ImageButton @4 [id="back_btn", label="返回", click]
      - EditText @6 [id="input_user", hint="用户名", focused, setText]: "alice"
      - LinearLayout @5 [click]:
          - TextView @7: "登录"
      - MaterialButton @8 [disabled, click]: "获取验证码"
      - RecyclerView @9 [scroll, +3 folded, +12 below]:
          - CouponCardView @10 [click]:
              - TextView @11: "价格: ¥99"
              - SwitchCompat @12 [checked, click]
      - TextView @13 [click, blocked? by @30 (DialogMaskView)]: "提交"
      - FrameLayout @14 [blocked? by @30, +42 nodes]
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
3. **全局递增编号**：首份快照根节点为 `@1`；第二次完整 `tree` 的最小编号大于第一份的最大编号；此时用第一份的编号 `tree @ref` 返回 `STALE_REF`；`tree @ref` 与 `find` 不改变已有编号；App 重启后直接 `tree @<旧编号>` 返回 `STALE_REF`，重新 `tree` 后编号接着重启前继续递增；编号大于当前快照最大值返回 `NOT_FOUND`。
4. **弹窗遮罩与透明拦截**：弹窗覆盖底层页面时底层折叠为 `[blocked by @30, +N nodes]`；透明可点击 View 自身被省略记 `+1 hidden`，同时下层按钮标 `blocked? by @<transparentRef>`。
5. **文本字段分离**：同时带 `testId`、`contentDescription` 的图标按钮输出 `[id="…", label="…"]` 且无冒号值；`label` 与 `text` 相同时只输出 `text`。
6. **特殊文本安全性**：节点文本与 `hint` 含 `: `、`#tag`、双引号、换行、Emoji 时，输出仍能通过标准 YAML 解析。
7. **子树与全量模式**：`muse tree @7 --full` 返回完整未折叠子树，且同一节点 `@ref` 与压缩模式完全一致。
8. **混排框架（M1.2）**：View + `AndroidComposeView` 混排页面，Compose 节点按 `Compose.<Role>` / `ComposeNode` 正常挂入同一棵树。
