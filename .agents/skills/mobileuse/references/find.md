# find

在当前界面的完整树中搜索控件。

## 用法

```text
muse find [text] [--class C] [--id ID] [--exact]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `text` | 默认在 text、hint、label、value 任一字段中匹配子串，忽略大小写 | 可省略 |
| `--class C` | 类名全等（简短或完整类名） | — |
| `--id ID` | 与 testId 全等（控件标识） | — |
| `--exact` | 文本改为区分大小写的全等匹配 | 关闭 |

## 使用条件与约束

持有设备锁，选定已连接的前台应用。应用需支持界面采集。

文本、--class 和 --id 至少提供一项，多个条件须同时满足。

--exact 只改变文本匹配方式，单独使用无法构成搜索条件。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.snapshotId` | `string` | 可选 | 本次采集的快照标识 |
| `data.snapshotPath` | `string` | 必有 | 本次冻结快照的完整 JSON 文件路径 |
| `data.matches` | `object[]` | 必有 | 全部匹配，未命中时为空数组 |
| `data.matches[].ref` | `string` | 必有 | 当前 SDK 会话中的节点引用 |
| `data.matches[].className` | `string` | 必有 | 简短类名 |
| `data.matches[].text` | `string` | 可选 | 控件文本 |
| `data.matches[].hint` | `string` | 可选 | 提示文本 |
| `data.matches[].label` | `string` | 可选 | 辅助功能标签 |
| `data.matches[].value` | `string` | 可选 | 控件值 |
| `data.matches[].testId` | `string` | 可选 | 控件标识 |
| `data.matches[].disabled` | `boolean` | 可选 | 仅禁用时返回 true |
| `data.matches[].actions` | `string[]` | 必有 | 控件声明的动作 |
| `data.matches[].visibility` | `string` | 可选 | 正常可见时省略，例如视口下方标记为 offscreen(below) |
| `data.matches[].parent` | `string` | 可选 | 存在父节点时返回其引用 |

## 使用场景

已知文本、类名或控件标识时使用 `find`。搜索覆盖本次采集的完整树，包括在压缩展示中折叠、隐藏或位于视口外的节点。尚未构建的列表项需要先滚动到相应区域。

## 示例

以下示例使用 Bash 和 `jq`，已选定前台应用并持有设备锁。核对某次搜索的结果时，保存回执并读取其中的文件路径。

```bash
result=$(muse find 登录 --exact) &&
  jq '.data.matches' <<<"$result" &&
  snapshot=$(jq -er '.data.snapshotPath' <<<"$result") &&
  jq '.tree' "$snapshot"
```

需要查看控件当前的子树时，先确认只有一个匹配再展开。

```bash
result=$(muse find --id input_user) &&
  ref=$(jq -er '.data.matches | select(length == 1) | .[0].ref' <<<"$result") &&
  muse tree "$ref" --full --format json
```

再次执行 `find`、`tree` 或 `tree @ref` 都会重新采集。只有直接读取本次 `snapshotPath` 指向的冻结快照才能核对同一次采集。`find` 和 `tree @ref` 保留原有的界面差异基线。

## 结果判断与异常处理

- 零个匹配时，确认当前页面、筛选条件和控件是否已经加载。使用 `--exact` 时还要检查大小写和完整文本。根据页面状态等待或滚动后再查询。
- 唯一匹配时，核对业务内容、可见性、禁用状态和动作。文本节点的点击动作可能属于父控件，沿 `parent` 检查动作归属后选择控件引用。
- 多个匹配时，先在冻结快照中对照父节点、相邻文本和业务区域。例如两个按钮都显示“登录”时，检查目标表单及输入框，再用标识或类名缩小范围。仍有歧义时停止操作，避免直接选择第一项。

遇到 `STALE_REF` 时重新搜索。遇到 `OFFSCREEN` 时先滚动至可见区域再确认。应用退到后台时先恢复前台，出现 `AMBIGUOUS` 时用 `muse apps` 核对进程并显式选择。
