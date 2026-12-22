# UI 操作回执与界面变化

[点击](tap.md)、[双击](doubletap.md)、[长按](longpress.md)、[滑动](swipe.md)、[拖动](drag.md)和[按键](key.md)共用以下规则。

## 发送回执

成功时默认输出紧凑文本（`--format text`）。首行显示动作、目标和 `sent`。设备后端完成发送后，仍需通过界面状态或应用回调确认操作效果。

脚本用 `--format json` 读取完整回执。`data.delivery=sent` 表示已发送，`deviceId` 标识设备，`via` 标识输入后端（Android 为 `adb`，iOS 模拟器为 `indigo`）。各命令的目标和落点字段见对应命令页。

命令失败时始终返回 [JSON 错误回执](../cli.md#输入失败回执)。`error.data.delivery=not_sent` 表示提交前已停止。`unknown` 表示无法确认是否送达，需先检查界面，避免重复操作。

## 操作后的界面

通过节点引用、`--app` 或 `MUSE_APP` 确定目标应用且应用支持采集时，SDK 在输入发送后[等待界面刷新](../architecture/live-node-queries.md#4-在操作后返回界面差异)，再采集一次界面。未绑定应用或应用不支持采集时，只返回发送回执。

文本和 JSON 共用[差异基线](../architecture/live-node-queries.md#4-在操作后返回界面差异)。基线取同一连接上次成功返回的无引用 `tree` 或操作后界面。`tree @ref` 和 `find` 保留原基线。差异包括两次观察之间的异步变化，仍在执行的动画或网络请求可能在采集后才更新。

### 默认文本

首次观察没有基线时输出全局[紧凑树](tree.md#4-输出格式)。已有基线时，按会话引用比较两次默认展示树。无展示变化时输出 `diff: none`。采集失败时在 `sent` 后输出 `ui: unavailable`、错误码和原因，保留上次基线。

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

[屏幕裁剪标记](tree.md#4-输出格式)变化时显示新值，标记消失时显示 `clipped=null`。展示计数变化时显示当前总数，如 `+3 below`，归零时显示 `below=0`。节点增删和计数变化同时发生时，两者都显示。

文本关注内容、状态、操作能力、遮挡、页面与屏幕变化。换父节点或同级相对顺序改变时显示新位置，单纯插入或移除引起的后续索引偏移不逐项列出。原始坐标、内部包装层和隐藏节点等细节可通过 JSON 查看。

### JSON 回执

`--format json` 将操作后的界面放在 `data.ui` 中。

| `ui.kind` | 内容 |
|---|---|
| `full` | 当前连接尚无基线，`text` 返回全局紧凑树 |
| `diff` | 相对 `baseSnapshotId` 的变化。`added` 和 `changed` 按 `@ref` 索引。`removed` 列出消失的编号，屏幕信息变化时附带 `screen` |
| `unavailable` | `code` 和 `message` 说明未取得界面的原因，保留原基线和输入回执，避免重发 |

`full` 和 `diff` 的 `snapshotId`、`snapshotPath` 对应操作后保存的完整树。比较覆盖节点、页面、属性和顺序。`parent` 表示父引用，根为 `null`，`index` 从 0 开始。`changed` 只列有变化的顶层字段，移除字段时值为 `null`。节点本次消失后，原对象重新挂载仍可沿用原编号。
