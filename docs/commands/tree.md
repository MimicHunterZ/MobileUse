# `muse tree` 命令契约

```sh
muse tree [@ref] [--full] [--depth N] [--format yaml|json|text]
```

先用 `muse lock` 取得设备锁，通过 `MUSE_LOCK` 或 `--lock` 传入。连接多个 App 时用 `--app` 指定目标。通用选项见 [CLI 规范](../cli.md)，采集、跨框架回填和编号实现见 [UI 快照架构](../architecture/ui-snapshot.md)。

## 1. 刷新与查询

**是否提供 `@ref` 决定是否刷新。** `--full`、`--depth` 和 `--format` 只改变本次展示。

| 命令 | 数据来源 | 结果 |
|---|---|---|
| `muse tree` | 重新采集 | 紧凑文本、快照编号和完整 JSON 路径，与 `--format text` 相同 |
| `muse tree --format yaml` | 重新采集 | YAML 1.2 格式的压缩树和完整 JSON 路径 |
| `muse tree @12` | 当前快照 | 保留指定根，独立计算该子树的公共属性和遮挡简写 |
| `muse tree --full` | 重新采集 | 新快照的完整节点层级，紧凑文本仍省略坐标 |
| `muse tree --depth 3 --format json` | 重新采集 | 压缩后最多三层的 JSON，文件仍保存完整树 |
| `muse tree @12 --format yaml` | 当前快照 | 按 YAML 格式展开压缩后的子树 |
| `muse tree @12 --full --format json` | 当前快照 | 展开该节点的已采集后代，包含坐标、状态和扩展字段 |
| `muse find --class InkWell` | 当前完整树，无快照时先采集一次 | 搜索包括折叠、隐藏和视口外节点在内的全部已采集节点 |

`@ref` 可以指向页面。此时通过 `pages` 中的 `rootId` 展开对应 View 子树。局部结果沿用原 `snapshotId` 和 `snapshotPath`，压缩时仍保留子树内的页面根节点，输出时省略整份 `pages`。想查看**同一份**完整树时直接读取 `snapshotPath`，再执行无引用的 `tree` 会刷新。

在 [UIKit 与 SwiftUI 混排页面](../architecture/ui-snapshot.md#swiftui)中，按宿主引用展开可以看到已关联的原生控件。标识唯一归属到原生输入框、开关或滚动容器时，按该标识搜索可直接读取对应状态和动作。关联存在歧义时，原生节点留在 UIKit 层级，可在完整 JSON 中查看 SwiftUI 挂载点的 `ext.mountSource` 和 `ext.mountCandidates`。

SwiftUI 节点的 [`ext.geometry`](../architecture/ui-snapshot.md#swiftui) 标明坐标来源。`shared` 表示共享布局范围，`drawing` 表示文字绘制范围，均不能单独用来确定点击位置。

Android 支持窗口焦点采集时，JSON 的 `screen.hasWindowFocus` 表示采集时至少一个应用窗口是否拥有焦点。所有应用窗口均失焦时，紧凑文本与 YAML 在顶层显示 `hasWindowFocus: false`。系统权限框、切换窗口等都可能触发失焦。此时先检查设备画面，再决定是否按应用树操作。系统按钮不会出现在应用树内。旧版 SDK 未提供该字段时，焦点状态未知。

## 2. 引用与文件

- 每个设备上的每个 App 在 `mused` 内存中至多保留一份当前快照。应用内容变化不会改写已发布的记录。要观察滚动、切页或重组后的画面，执行 `muse tree`。
- 在排队或查找 App 期间取消刷新，当前引用仍有效。开始刷新时，在请求 SDK 前作废旧引用。此后取消或失败都不会恢复原快照。App 断连后旧引用失效，重连后编号继续递增。`mused` 重启后计数器重置，应重新采集并只使用新返回的引用。
- 每次完整采集在压缩和限深前写入 `$MUSE_HOME/artifacts/tree-<毫秒时间戳>-<UUID>.json`。`MUSE_HOME` 默认为 `~/.mobileuse`。目录按时间保留最近 20 份快照文件，清理时额外保护各 App 的当前文件。历史文件可供查阅，不能恢复已失效的引用。

## 3. 压缩与深度

[单次快照压缩](../architecture/tree-compression.md)统一说明[可见性、计数与深度](../architecture/tree-compression.md#可见性计数与深度)、[节点分类与折叠](../architecture/tree-compression.md#节点分类与折叠策略)及[按引用展开](../architecture/tree-compression.md#按引用渐进式展开)。

## 4. 输出格式

### 紧凑文本

`muse tree` 默认使用 `--format text` 输出紧凑文本。按 `类名 @编号` 识别节点，两空格表示一级缩进。顶层的 `common` 和 `blocker` 只对本次结果生效。`--full` 保留原始层级，`--depth` 可限制展示深度。字段写法和示例见[紧凑文本](../architecture/tree-compression.md#紧凑文本)。需要结构化数据时使用 `--format json`。

以下为 `muse tree` 默认输出，使用 [A20 原始快照](../../e2e/mobileuse-android-demo-review.html#A20) 重放，路径以示例用户目录表示。图表的季度和数值保留在同一节点上。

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

依赖 YAML 解析的脚本须显式传入 `--format yaml`，成功时返回裸 YAML 1.2。顶层包括 `snapshotId`、`snapshotPath` 和 `tree`，按需附加 `hasWindowFocus`、`pages` 和 `truncated`。节点键、字段顺序、文本和计数见[现有 YAML 和 JSON](../architecture/tree-compression.md#现有-yaml-和-json)。

### iOS 遮挡证据

Agent 用快照中的 `@ref` 定位节点。`click` 表示控件具有点击能力，实际回调取决于命中结果和手势竞争。仅在裁剪后的目标区域被完全覆盖时标记遮挡。按引用执行 `muse tree @N --full --format json` 可以查看对应节点。局部覆盖保留原有可见状态。

排查时，在目标节点的 JSON 中读取 [`ext.occlusion`](../architecture/ui-snapshot.md#ios-遮挡判断)。仅有遮挡证据时才提供此对象。`snapshotPath`、完整和压缩 JSON、按引用展开的子树均使用屏幕物理像素（px）。SDK 的原始几何与 `screen.unit` 一致，`mused` 在输出时统一换算。

| 字段 | 含义 |
|---|---|
| `coverage` | `partial` 为局部矩形覆盖，`full` 为完整覆盖，`path` 需进一步检查路径 |
| `tested` | 本次判断使用的裁剪后矩形，可能小于节点的 `bounds` |
| `remaining` | 扣除矩形遮挡后剩余的几何候选矩形。完整覆盖时为空数组 |
| `blockers` | 各遮挡者的 `byId`、`byName`、`inferred` 和 `source`。来源为 UIKit 窗口命中 `windowHitTest` 或 SwiftUI 同宿主推断 `swiftuiStack`。所有引用均可在同一份完整树中解析 |

候选区域只描述几何范围。触摸能否响应、由谁接收、业务回调是否执行，需要实际交互验证。[双版本独立对照](../research/ios-validation.md#双版本快照报告)中两侧各露出 6 pt，距左右边缘各 3 pt 的两次点击在 iOS 16.0 均未新增回调，26.5 均由下层按钮接收。

### SwiftUI 路径和手势

紧凑文本与 YAML 按 `@ref` 定位控件，省略坐标。使用 `muse tree @N --full --format json` 查看包含手势修饰器的完整子树。下列几何和距离均以 px 表示。

- `ext.hitPath` 保存屏幕路径。`clip` 是裁剪矩形，`evenOdd=true` 使用奇偶填充，否则使用非零环绕规则。`elements` 按顺序保存指令 `verb` 和绝对坐标数组 `coords`。每对数值为 x、y。`M` 移动至起点，`L` 连接直线，`Q` 和 `C` 依次给出一个或两个控制点以及终点，`Z` 闭合子路径且坐标为空。曲线坐标保留小数。
- `coverage=path` 时，先检查点是否位于 `remaining` 内。目标有路径时还要落在目标的裁剪范围及填充区域内。按 `blockers[].byId` 展开遮挡者，排除落在上层路径裁剪范围及填充区域内的点。路径声明本身不产生 `click`。
- `ext.gesture.priority` 记录 `high`、`default`、`simultaneous` 或 `unknown`，可读取手势掩码时记录 `mask`。`tree.kind` 为 `tap` 时读取点击次数 `count`，`longPress` 记录秒数 `seconds` 与最大移动距离 `maximumDistance`，`drag` 记录最小移动距离 `minimumDistance`。组合手势 `exclusive`、`sequence`、`simultaneous` 的 `children` 按声明顺序保留两个分支，未识别的手势标记为 `unknown`。回调顺序和实际接收者由运行时决定。

### 透明遮挡示例

以下为 `muse tree --format yaml` 和完整 JSON 的对照，来自 [Flutter 设备报告的透明遮挡场景](../../e2e/mobileuse-flutter-demo-review.html#stack)中的同一份快照，路径以示例用户目录表示。实际查询时使用本次输出中 `blocked by` 后的引用。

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

`@4787` 透明但能拦截触摸，默认视图只在遮挡关系中引用它。执行 `muse tree @4787 --full --format json` 可查看该子树。下例摘录 `data.tree[0]`，省略 `children`。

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
| `--format json` | 标准 `{ok, command, data, meta}` 信封。`data` 包含 `snapshotId`、`snapshotPath`、`screen`、`tree` 和可选 `pages`。省略计数放在由 `"@编号"` 索引的 `counters` 中 |
| `snapshotPath` 文件 | `capturedAt`、`snapshotId`、`screen`、可选 `pages` 和完整 `tree`。无 CLI 信封，始终按全量且不限深保存 |

两种 JSON 均使用屏幕物理像素。SDK 如上报 `pt`，`mused` 按 `screen.scale` 同步换算屏幕尺寸、`windowOrigin` 与节点 `bounds`。

## 5. 错误

| 错误码 | 触发条件 |
|---|---|
| `INVALID_ARGS` | 编号、深度、格式或参数组合非法 |
| `LOCK_REQUIRED` / `DEVICE_BUSY` | 缺少有效锁或设备被占用 |
| `AMBIGUOUS` | 有多个候选设备或 App，需明确目标。iOS 应用有多个带可见窗口的活跃前台场景时，错误消息列出场景标识，保留一个前台场景后重试 |
| `STALE_REF` | 无有效快照、连接已更换或引用属于旧快照 |
| `NOT_FOUND` | 设备或 App 不存在、当前快照中没有该编号，或指定页面没有可展开根节点 |
| `NOT_FOUND` 且消息为 `Flutter snapshot channel not ready` | 引擎的采集通道尚未就绪，待首帧显示后重新采集 |
| `UNSUPPORTED` | App 未声明 `ui.getTree`，或 SwiftUI 调试记录缺失、环境不可用、布局字段不全或记录格式无法解析 |
| `INTERNAL` | SwiftUI 节点缺少可合并的布局信息，或 SDK 采集、编码失败 |
| `APP_NOT_FOREGROUND` | App 不在前台或没有活动窗口 |
| `TIMEOUT` | 采集或 RPC 超时、Flutter 宿主在采集中失效，或 SDK 返回不完整树 |
| `DISCONNECTED` / `PROTOCOL_MISMATCH` | 连接中断或响应不符合协议 |

[端到端用例](../../e2e/android.test.ts) 覆盖 YAML 转义与字段分离、深层折叠、局部展开、引用失效、遮挡与混排。可对照 [Android 设备报告](../../e2e/mobileuse-android-demo-review.html) 和 [Flutter 设备报告](../../e2e/mobileuse-flutter-demo-review.html)。
