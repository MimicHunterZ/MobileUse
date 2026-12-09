# `muse tree` 实现细节

> 状态：草案 v0.1。架构背景见 [architecture.md](../architecture.md)，CLI 总览见 [cli.md](../cli.md)。

## 1. 命令与职责边界

```bash
muse tree [@ref] [--full] [--depth N] [--format yaml|json]
```

| 层 | 职责 |
|---|---|
| `muse` CLI | 参数解析、将 `mused` 返回的 RPC 结果按模式输出为裸 YAML 或统一 JSON 信封 |
| `mused` | 校验设备锁、向 SDK 发 `ui.getTree`、缓存完整快照（生成 `snapshotId`）、执行压缩与 YAML 序列化、在 `--format json` 时统一换算像素 `bounds` |
| SDK | 主线程采集节点树与三态可见性、通过 `NodeRegistry` 分配稳定的整数 `@ref`、附带实时 `screen` 参数 |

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
  D->>SDK: ui.getTree {rootId?, includeHidden: true}
  SDK->>SDK: 主线程采集窗口 + NodeProvider + 可见性 + 分配整数 id
  SDK-->>D: {screen, roots[]}
  D->>D: 存完整快照 → snapshotId
  alt format == yaml (默认)
    D->>D: 压缩折叠(非 --full) → 按 --depth 截断 → 序列化为裸 YAML
    D-->>CLI: RPC result {snapshotId, yaml, truncated?}
    CLI->>CLI: 直接输出 result.yaml
  else format == json
    D->>D: 换算 bounds 为截图物理像素 → 可选压缩/截断
    D-->>CLI: RPC result {snapshotId, screen, tree, truncated?}
    CLI->>CLI: 封装输出 JSON 信封 {ok, command, data, meta}
  end
```

## 3. 协议 Schema（`ui.getTree`）

```ts
// Request
interface UiGetTreeParams {
  rootId?: number;          // 指定 @ref 时仅采集该节点子树；省略则采集全部可见窗口
  includeHidden?: boolean;  // 默认 true，供 mused 统计 +N hidden 与 diff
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
  truncated?: boolean;      // 超出主线程时间预算被部分截断时为 true
}

interface RawNode {
  id: number;               // NodeRegistry 分配的递增整数（CLI 写作 @<id>）
  className: string;        // 完整类名，如 androidx.appcompat.widget.AppCompatTextView
  simpleName: string;       // 简短类名或虚拟节点类型，如 TextView / CouponCardView / Compose.Button
  role?: string;            // 仅框架显式声明的无障碍 / Compose 语义角色，不强行推断
  text?: string;
  label?: string;           // contentDescription / accessibilityLabel
  hint?: string;
  value?: string;
  resourceId?: string;      // Android id 名称 / iOS accessibilityIdentifier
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
- 单次树采集设软预算（默认 `150ms`），超过预算停止继续展开低优先分支并设 `truncated: true`，避免阻塞宿主 UI 造成 ANR / Watchdog。

### 4.2 多窗口采集顺序
- **Android**：通过成熟纯 Java hidden API bypass 库（如 `AndroidHiddenApiBypass`，无 native `.so`）读 `WindowManagerGlobal.mViews` 获取当前进程全部活跃窗口根 View（Activity `DecorView`、`Dialog`、`BottomSheetDialog`、`PopupWindow` 的 `PopupDecorView`），过滤 `GONE` / 尚未 attach 的窗口，按窗口数组顺序（即 zOrder 从低到高）排列；若极端 ROM 反射失效，自动降级为 `ActivityLifecycleCallbacks` 追踪的当前顶层 Activity 窗口。
- **iOS**：遍历前台活跃 `UIWindowScene.windows`，过滤 `isHidden == true` 与 `alpha < 0.01` 的窗口，按 `windowLevel` 升序排列；软键盘区域额外通过 `UIKeyboardWillChangeFrameNotification` 记录（适配 iOS 16+ 独立进程键盘）。

### 4.3 `NodeProvider` 与节点描述
- 默认宿主 Provider（`ViewProvider` / `UIKitProvider`）深度优先遍历；遇到任一更高优先级 Provider `claims(host) == true`（如 `AndroidComposeView`）时，将该子树交给对应 Provider 产出。
- 单个 View / UIView 的语义字段提取按优先级取第一个命中：
  1. `NodeAdapter<T>`（自动发现的外部 debug 适配器）
  2. 内置描述器（`TextView`、`EditText`、`CompoundButton`、`RecyclerView`、`UILabel`、`UIButton`、`UITextField`、`UISwitch`、`UIScrollView` 等）
  3. 无障碍语义（Android `AccessibilityNodeProvider` 虚拟节点 / `AccessibilityNodeInfo`；iOS `accessibilityElements`）
  4. 启发式反射（默认关闭，显式开启时标 `origin: "heuristic"`）
- **显示名称 `simpleName`**：
  - View / UIKit：取 `simpleName`（匿名内部类回退到父类短名）。
  - Compose 虚拟节点：有显式 `SemanticsProperties.Role` 时用 `Compose.<Role>`（如 `Compose.Button`），否则用 `ComposeNode`；若存在 `testTag` 写入 `ext["compose.testTag"]`。

### 4.4 `NodeRegistry`（`@ref` 整数 id 分配）
由 SDK 内核统一维护，不再由 `mused` 二次映射：

- 全局递增计数器 `nextId`（从 `1` 开始，每次 App 进程启动归零）。
- **原生 View / UIView**：
  - **Android**：通过 AAR `ids.xml` 声明 `R.id.mobileuse_ref`，用 `view.setTag(R.id.mobileuse_ref, RefRecord(id, reuseEpoch))` 直接挂载在 View 实例上（天然按对象内存身份隔离，避免 `WeakHashMap` 按 `equals()` 冲突，且 `RefRecord` 不反向引用 View，随 View 自动 GC）；
  - **iOS**：通过 `objc_setAssociatedObject` 挂载值类型 `RefRecord(id, reuseEpoch)`，不强引用视图，随对象自动释放；
  - 反向表 `Map<Int, WeakReference<Any>>` 供 `resolve(id)` 快速反查，配合 `ReferenceQueue`（Android）或在每次 `getTree` 时顺手清理已回收的死弱引用。
- **列表复用防串味**：
  - Android：与 `mobileuse-core` 解耦（不静态引用 `RecyclerView`，避免纯 Compose App `NoClassDefFoundError`），通过可选视图复用适配层检测 `ViewHolder` detach/rebind（不以 `position` 变化直接作废，防止列表上方删行误杀可见项编号）；世代变化时作废子树旧 `id` 并重新分配。
  - iOS：在 `MobileUseRuntime` 中轻度 swizzle `UICollectionViewCell.prepareForReuse` / `UITableViewCell.prepareForReuse`，每次复用自增 cell 的关联世代号；世代变化时作废子树旧 `id`。
- **虚拟节点（Compose / 无障碍）**：
  - 以 `(providerId, localKey)` 为键双向映射到整数 `id`（Compose 通过公开 `RootForTest` 获取 `SemanticsOwner`，`localKey` 为 `<composeViewId>:<semanticsNode.id>`；`merged` / `unmerged` 语义树与嵌套 `AndroidView` 混排在 M2 细化）。
  - `resolve(id)` 反查出 `(providerId, localKey)` 后交由对应 Provider 解析；若目标已从当前语义树消失，清理映射并返回 `NOT_FOUND`。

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

## 5. `mused` 侧压缩算法与裸 YAML 序列化

### 5.1 快照缓存
- 每次 `muse tree` 成功后，将完整树连同请求范围元数据（`rootId`）存入该 App 的内存环形缓存，分配递增短 ID（`snap_01`、`snap_02`…），供 `muse diff` 按相同范围比对。
- 每个 App 默认保留最近 **20** 份快照，超限按 FIFO 淘汰；App 断连或重启时清空。

### 5.2 压缩归约规则（未传 `--full` 时执行）
压缩**只影响显示**：每个节点都有 `@ref`，压缩模式与 `--full` 模式下同一节点的 `@ref` 相同，`find`/`props`/`locate`/`eval` 对被压缩掉的节点同样可用。采用**单遍后序遍历**（先压缩折叠，再按 `--depth N` 截断，避免深层布局包装层先被 depth 切掉导致底层按钮消失）；**不做单文本子孙上提**，严格保留真实节点层级：

1. **显式根强制保留**：若用户指定了 `muse tree @ref`，该根节点无论是否纯布局或 `hidden` 均强制保留。
2. **丢弃 `hidden` 节点**：不输出，向最近保留父节点累加 `hiddenCount`（透明拦截者不强制在压缩树中展开，遮挡标记里的 `@30 (SimpleName)` 已足够，`--full` 模式包含它）。
3. **丢弃 `offscreen` 节点**：不输出，在滚动容器上按方向累加 `aboveCount` / `belowCount` / `leftCount` / `rightCount`（非滚动容器累加 `offscreenCount`）。
4. **整层 `blocked` 折叠**：由 §4.5 模态窗口短路整层标记为 `blocked` 的窗口/容器，折叠为单行摘要：`<simpleName> @<id> [blocked[?] by @<byId>, +<N> nodes]`（`N` 为被折叠的压缩前可见节点数）。
5. **节点保留条件**（满足任一即保留）：
   - 可交互：`actions` 非空；
   - 带信息：`text` / `label` / `hint` / `value` 非空（空字符串 `""` 不算），或有描述的图片节点；
   - 结构性：窗口根、滚动容器（`state.scrollable`）、弹窗、Tab、外部 `NodeProvider` 挂载点（如 `AndroidComposeView`、未来的 WebView）；
   - 单个被遮挡的可见节点（保留并附 `blocked[?] by @<byId> (<byName>)`）。
6. **折叠纯布局包装层**：不满足保留条件的节点移除自身，将其保留子节点上提到父级，并向父级累加 `foldedCount`。
7. **`--depth N` 截断**：窗口根（或显式 `@ref` 根）深度为 `1`（`N >= 1`），在压缩后的树上限制深度，被截断的保留后代在父节点标注 `+<N> deeper`。

**渐进展开建议**（需要查看被压缩内容时，从小到大取，避免一上来拉全量）：
1. `muse find` 按文字、类名或 resourceId 定位，再用 `muse props @ref`；
2. `muse tree @ref --full` 只展开目标子树的全量；
3. `muse tree --full` 拉整棵树全量。

### 5.3 裸 YAML 序列化规范
要求产出 **100% 合法 YAML 1.2**（使用标准 YAML 序列化库生成，不手写易漏的黑名单转义），同时不包含 `app` 与任何坐标：

- **顶层结构**：固定为 `snapshotId`、`truncated`（仅超预算为 `true` 时输出）与 `tree`。
- **文本长度截断**：为省 token 并彻底规避 YAML 1.2 隐式键 1024 字符上限，树输出中的单个文本字段（`text`、`value`、`label`、`hint`）超过 **160 字符**时自动截断为 `前160字…(len=N)`；完整全文通过 `muse props @ref` 获取。
- **节点键格式**：`<simpleName> @<id>[ [<meta>]]`，由 YAML 序列化库自动处理混淆类名（如 `$` 开头）或特殊字符引号转义。
  - `<meta>` 字段按固定顺序输出（保证金样稳定）：
    1. `role=<role>`（仅 `role` 非空且与 `simpleName` 不同时）
    2. `tag="<testTag>"`（Compose `testTag` 等）
    3. `hint="<hint>"`
    4. 状态标签：`disabled`（仅 `enabled == false` 时）、`checked`、`selected`、`focused`；`--full` 模式下额外输出 `hidden` / `offscreen`
    5. 动作标签：`click`、`longClick`、`setText`、`scroll`
    6. 遮挡标签：`blocked by @30 (MaskView)`（Android 推断时加 `?`：`blocked? by @30 (MaskView)`）
    7. 折叠统计：`+N folded`、`+N hidden`、`+N below`、`+N above`、`+N left`、`+N right`、`+N offscreen`、`+N deeper`、`+N nodes`
- **文本放置规则**：
  - **无子节点且有展示文本**（非空 `text`，其次 `value` / `label`）：输出为键值映射 `<key>: "<escaped>"`，文本放入标准双引号字符串。
  - **无子节点且无文本**：输出为纯字符串列表项 `- <key>`。
  - **有子节点**：输出为映射 `- <key>:` 并在下级缩进输出子节点；若容器自身也有非空文本，写入 `<meta>` 的 `text="..."`。

**输出示例**：

```yaml
snapshotId: snap_01
tree:
  - DecorView @1:
      - EditText @4 [hint="用户名", setText, focused]: "alice"
      - LinearLayout @5 [click]:
          - TextView @6: "登录"
      - MaterialButton @7 [click, disabled]: "获取验证码"
      - RecyclerView @8 [scroll, +3 folded, +12 below]:
          - CouponCardView @9 [click]:
              - TextView @10: "价格: ¥99"
              - SwitchCompat @11 [click, checked]
      - TextView @12 [click, blocked? by @30 (DialogMaskView)]: "提交"
      - FrameLayout @13 [blocked? by @30, +42 nodes]
```

## 6. 错误码

| 错误码 | 触发场景 |
|---|---|
| `INVALID_ARGS` | 参数非法（如 `--depth 0`、`--format` 非法、`-d` 与 `--lock` 冲突） |
| `LOCK_REQUIRED` / `DEVICE_BUSY` | 未持锁或设备被其他 Agent 锁定 |
| `NOT_FOUND` | 指定的设备、App 或 `@ref` 不存在/已失效（`data.kind` 标明类型） |
| `UNSUPPORTED` | 目标 App 未声明 `ui.getTree` 能力 |
| `APP_NOT_FOREGROUND` | 目标 App 不在前台 |
| `TIMEOUT` | 主线程采集超时或连接超时 |
| `DISCONNECTED` | 采集过程中 App 断开或崩溃 |

## 7. 验收用例（金样测试）

1. **基础页面**：含 `EditText`、`LinearLayout[click]`、禁用按钮、开关的登录页，验证裸 YAML 合法（标准 YAML 解析器通过）且不含坐标。
2. **深层布局折叠 + `--depth`**：6 层无语义 `FrameLayout` 嵌套一个按钮，验证 `--depth 3` 仍能看到按钮且父节点标 `+N folded`。
3. **列表复用失效**：`RecyclerView` / `UICollectionView` 滚动触发 ViewHolder / Cell 复用后，旧 `@ref` 调 `props`/`tap` 返回 `NOT_FOUND`，新树分配新 `@ref`。
4. **弹窗遮罩与透明拦截**：弹窗覆盖底层页面时底层折叠为 `[blocked by @30, +N nodes]`；透明可点击 View 自身被省略记 `+1 hidden`，同时下层按钮标 `blocked? by @<transparentRef>`。
5. **特殊文本安全性**：节点文本与 `hint` 含 `: `、`#tag`、双引号、换行、Emoji 时，输出仍能通过标准 YAML 解析。
6. **子树与全量模式**：`muse tree @7 --full` 返回完整未折叠子树，且同一节点 `@ref` 与压缩模式完全一致。
7. **混排框架（M2）**：View + `AndroidComposeView` 混排页面，Compose 节点按 `Compose.<Role>` / `ComposeNode` 正常挂入同一棵树。
