# `muse tree` 命令契约

```sh
muse tree [@ref] [--full] [--depth N] [--format yaml|json|text]
```

需先通过 `muse lock` 获取设备锁（`MUSE_LOCK` 或 `--lock`）。`tree` 与 `find` 共用 [CLI 应用选择规则](../cli.md#2-全局参数与环境变量)，采集与回填见 [UI 快照架构](../architecture/ui-snapshot.md)。

## 1. 刷新与查询

**是否提供 `@ref` 决定是否刷新。** `--full`、`--depth` 和 `--format` 只改变本次展示；`muse find` 共享同一份当前完整树（仅尚无快照时触发一次采集）。

| 命令 | 数据来源 | 结果 |
|---|---|---|
| `muse tree` | 重新采集 | 紧凑文本、快照编号与完整 JSON 路径（同 `--format text`） |
| `muse tree --format yaml` | 重新采集 | YAML 1.2 压缩树与完整 JSON 路径 |
| `muse tree @12` | 当前快照 | 以 `@12` 为根独立计算公共属性与遮挡简写 |
| `muse tree --full` | 重新采集 | 新快照完整层级，紧凑文本仍省略坐标 |
| `muse tree --depth 3 --format json` | 重新采集 | 压缩后最多三层的 JSON，文件仍存完整树 |
| `muse tree @12 --format yaml` | 当前快照 | 按 YAML 展开压缩后的子树 |
| `muse tree @12 --full --format json` | 当前快照 | 展开 `@12` 的已采集后代，含坐标、状态与扩展字段 |

- `@ref` 指向页面时通过 `pages[].rootId` 展开对应子树。局部结果沿用原 `snapshotId` 与 `snapshotPath`，压缩时保留子树内页面根节点但省略顶层 `pages`。需查**同一份**完整树时直接读取 `snapshotPath`，再次执行无引用的 `tree` 会触发刷新。
- [UIKit 与 SwiftUI 混排页面](../architecture/ui-snapshot.md#swiftui)中，按宿主引用展开可查看已关联的原生控件；标识唯一归属时可直接按标识搜索，存在歧义时原生节点留在 UIKit 层级，可在完整 JSON 查看挂载点的 `ext.mountSource` 和 `ext.mountCandidates`。SwiftUI 节点的 `ext.geometry` 标明边界来源。`shared`（共享布局）需要额外的手势范围，`drawing`（独立文字绘制范围）可用于选点。
- Android 的 JSON 快照始终包含 `screen.hasWindowFocus`，表示是否有应用窗口持有焦点。全部失焦时，紧凑文本与 YAML 在顶层输出 `hasWindowFocus: false`。系统权限框等系统窗口不在应用树内，此时应先核对设备画面。

## 2. 引用与文件

- 每个设备上的每个 App 在 `mused` 内存中至多保留一份当前快照；应用内容变化不会改写已发布记录。
- App 退到后台时保留当前快照。保持连接期间，`tree @ref` 和已有快照上的 `find` 仍可用。`mused` 已知应用在后台时，完整刷新返回 `APP_NOT_FOREGROUND`，保留原快照和引用。此时若没有当前快照，`find` 也会返回该错误。
- 刷新时以 `ui.getTree` 请求写入 SDK 连接为界。请求发出前取消、参数校验失败或同步写入失败时，旧引用仍然有效。请求发出后旧引用立即失效，即使随后取消、超时或 SDK 因应用切到后台而返回 `APP_NOT_FOREGROUND`，也不恢复原快照。App 断连后旧引用失效，重连后编号继续递增。`mused` 重启后计数器重置，需重新采集。
- 每次完整采集在压缩与限深前写入 `$MUSE_HOME/artifacts/tree-<毫秒时间戳>-<UUID>.json`（`MUSE_HOME` 默认 `~/.mobileuse`）。目录按时间保留最近 20 份文件并额外保护各 App 当前快照文件；历史文件仅作查阅，不可恢复已失效引用。

[引用点击](tap.md)与 `find` 使用同一份完整树。若滚动、展开菜单或切换页面可能改变目标位置，需要最新坐标时执行无引用的 `muse tree`，再从新快照选择引用。仅展开旧引用或重复搜索不会更新位置。

## 3. 压缩与深度

节点分类、布局折叠、可见性、计数、限深与按引用展开规则见[单次快照压缩](../architecture/tree-compression.md)。

## 4. 输出格式

### 紧凑文本

`muse tree` 默认输出紧凑文本（`--format text`），以 `类名 @编号` 标识节点、两空格缩进；顶层 `common` 和 `blocker` 仅对本次输出生效，`--full` 保留原始层级，`--depth` 限制展示深度。语法见[紧凑文本](../architecture/tree-compression.md#紧凑文本)。

以下为 [自绘图表的历史快照](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html#A20) 的默认输出示例：

```text
snapshotId: snap_20
snapshotPath: /Users/demo/.mobileuse/artifacts/tree-1797133100988-c939dc90-52a7-4de3-b16a-ee5012237503.json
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

### YAML

需机器解析 YAML 时须显式传入 `--format yaml`，返回裸 YAML 1.2：顶层含 `snapshotId`、`snapshotPath`、`tree` 及可选 `hasWindowFocus`、`pages`、`truncated`；键名与顺序见[现有 YAML 和 JSON](../architecture/tree-compression.md#现有-yaml-和-json)。

### 页面和操作

默认 `pages` 省略隐藏根，折叠没有独立内容且只包含一个可定位子页的框架容器。业务控制器、独立导航操作、分栏和模态入口保留。完整 JSON 中 `isContainer` 标记框架容器，`isPresented` 标记直接呈现的模态页。省略页面入口不注销原引用，仍可从同一份快照按页展开。

`actions` 描述已识别的操作。紧凑文本与 YAML 直接列出动作和可用参数，JSON 在 `ext.actionParams` 中按动作名组织参数。选择目标时还要检查启用、可见性与遮挡。

| 操作 | 参数及含义 |
|---|---|
| `click`、`doubleClick`、`longClick` | 单击、双击、长按。长按可附 `minimumDurationMs` |
| `drag`、`longPressDrag` | 拖动、长按后拖动。可附 `minimumDistance`（px），单轴拖动可附 `axis`，先长按时可附 `minimumDurationMs` |
| `swipe`、`pinch`、`rotate` | 滑动、双指缩放、旋转。已知单一滑动方向时附 `direction` |
| `scroll`、`setText`、`setProgress` | 滚动、输入、设置进度。可设置进度时不据此推断拖动或滚动 |
| `expand`、`collapse`、`dismiss` | 展开、收起、关闭。按框架实际声明输出 |

iOS 无障碍节点的 `ext.geometry=unavailable` 表示没有有效屏幕矩形，零矩形只用于表示空区域，不能据此选取触摸点。

### Android 触摸区域

View、Compose 和 UIKit 在完整 JSON 中通过 `ext.touch` 按需记录裁剪后的矩形 `clip`、覆盖或独立子动作的编号 `blockerIds`。View 和 UIKit 窗口根通过 `ext.window` 记录显示屏 `displayId` 和触摸能力 `touchable`。UIKit 窗口另有场景标识 `ext.sceneId` 和层级 `ext.windowLevel`。旋转变换使用屏幕坐标的 `ext.hitPath`，`clipsChildren` 表示该路径同时裁剪子节点。编号与节点使用同一份快照的全局编号。单独展开目标时，相关控件可能在子树外。

Compose 中已放置的布局保留原始 `bounds`，部分露出时另记录裁剪区域。仅声明 `pointerInput` 的布局可作为遮挡者出现在完整树中，其编号可以在 `blocked` 或 `blockerIds` 中找到。触摸处理器本身不产生 `click` 声明。

`visibility.blocked` 保留原有提示语义。普通控件的覆盖只影响[落点选择](tap.md#快照定位)。仅有中心遮挡提示时，其他覆盖区域可能缺失。

### iOS 遮挡证据

仅在裁剪后的目标区域被完全覆盖时标记遮挡，局部覆盖保留原有可见状态。`click` 仅表示控件具备点击能力，实际响应取决于运行时命中与手势竞争（可按 `muse tree @N --full --format json` 读取 [`ext.occlusion`](../architecture/ui-snapshot.md#ios-遮挡判断)，仅存在遮挡证据时提供）。

| 字段 | 含义 |
|---|---|
| `coverage` | `partial`（局部矩形覆盖）、`full`（完整覆盖）或 `path`（需进一步检查路径） |
| `tested` | 本次判断使用的裁剪后矩形，可能小于节点 `bounds` |
| `remaining` | 扣除矩形遮挡后剩余的几何候选矩形（完整覆盖时为空数组） |
| `blockers` | 遮挡者的 `byId`、`byName`、`inferred` 和 `source`（`windowHitTest` 或 `swiftuiStack`），引用可在同份完整树中解析 |
| `blockers[].cells` | UIKit 命中该遮挡者的候选分区，单位为全屏 px。旋转控件还需与其路径求交 |

候选区域只描述几何范围，真实触发需交互验证（见[双版本独立对照](../research/ios-validation.md#双版本快照报告)）。

### SwiftUI 路径和手势

SwiftUI 的 `bounds` 保留布局来源。按钮有手势绑定处的布局时，`ext.touch.clip` 保存其与视口的交集。`geometry=shared` 时仅在取得该独立范围后才提供此字段。

手势修饰器与路径几何需通过 `muse tree @N --full --format json` 查看，所有几何与距离单位均为 px：

- **`ext.hitPath`**：`clip` 为裁剪矩形，`evenOdd=true` 使用奇偶填充，否则为非零环绕规则；`elements` 按顺序保存指令 `verb` 与绝对坐标数组 `coords`（`x, y` 成对：`M` 起点、`L` 直线、`Q`/`C` 控制点与终点、`Z` 闭合且空坐标；曲线保留小数）。路径声明本身不产生 `click`。
- **`coverage=path`**：先检查点是否在 `remaining` 与目标裁剪/填充区域内，再按 `blockers[].byId` 排除落入上层路径裁剪与填充区域内的点。
- **`ext.gesture`**：`priority` 为 `high`、`default`、`simultaneous` 或 `unknown`，可读掩码时附 `mask`；`tree.kind` 为 `tap` 时含 `count`，`longPress` 含 `seconds` 与 `maximumDistance`，`drag` 含 `minimumDistance`。`pinch` 和 `rotate` 分别记录最小缩放变化与角度变化（弧度），`physicalButtonPress` 保留内部按键诊断。组合手势 `exclusive`、`sequence`、`simultaneous` 的 `children` 按声明顺序保留两分支，未识别手势记为 `unknown`。回调顺序与实际接收者由运行时决定。

### 透明遮挡示例

以下为 [Flutter 设备报告透明遮挡场景](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html#stack) 的 `muse tree --format yaml` 与 `muse tree @4787 --full --format json`（`data.tree[0]` 节选）：

```yaml
snapshotId: snap_10
snapshotPath: /Users/demo/.mobileuse/artifacts/tree-1797132783492-f9718124-46f1-4a0e-9cf2-419f6bbbfbe3.json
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
  "ext": { "local": true }
}
```

### JSON 输出与文件的区别

| 来源 | 内容 |
|---|---|
| `--format json` | `{ok, command, data, meta}` 信封；`data` 含 `snapshotId`、`snapshotPath`、`screen`、`tree`、可选 `pages` 及由 `"@编号"` 索引的省略计数 `counters` |
| `snapshotPath` 文件 | `capturedAt`、`snapshotId`、`screen`、可选 `pages` 与完整 `tree`；无 CLI 信封，始终全量且不限深 |

两者均使用屏幕物理像素（px）。SDK 上报 `pt` 时由 `mused` 按 `screen.scale` 统一换算屏幕尺寸、`windowOrigin` 与节点 `bounds`。

## 5. 错误

| 错误码 | 触发条件 |
|---|---|
| `INVALID_ARGS` | 编号、深度、格式或参数组合非法 |
| `LOCK_REQUIRED` / `DEVICE_BUSY` | 缺少有效锁或设备被占用 |
| `AMBIGUOUS` | 存在多个候选设备或 App；iOS 存在多个带可见窗口的前台场景时，消息列出场景标识，保留一个后重试 |
| `STALE_REF` | 无有效快照、连接已更换或引用属于旧快照 |
| `NOT_FOUND` | 设备/App 不存在、当前快照无此编号或页面无可用根节点；消息为 `Flutter snapshot channel not ready` 时需待首帧显示后重试 |
| `UNSUPPORTED` | App 未声明 `ui.getTree`，或 SwiftUI 调试记录缺失、环境不可用、布局字段不全或格式无法解析 |
| `INTERNAL` | SwiftUI 节点缺少可合并布局信息，或 SDK 采集/编码失败 |
| `APP_NOT_FOREGROUND` | App 不在前台或无活动窗口 |
| `TIMEOUT` | 采集或 RPC 超时、Flutter 宿主采集中失效，或 SDK 返回不完整树 |
| `DISCONNECTED` / `PROTOCOL_MISMATCH` | 连接中断或响应不符合协议 |

相关验证见[端到端用例](../../e2e/README.md)、[Android 设备报告](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-android-demo-review.html)与[Flutter 设备报告](https://github.com/MimicHunterZ/MobileUse/blob/1f27426d0c6b8bfe04acd772d498f50bd3e90cf5/e2e/mobileuse-flutter-demo-review.html)。
