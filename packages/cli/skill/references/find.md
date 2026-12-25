## 使用场景

已知文本、类名或控件标识时使用 `find`。搜索覆盖本次采集的完整树，包括在压缩展示中折叠、隐藏或位于视口外的节点。尚未构建的列表项需要先滚动到相应区域。

## 示例

以下示例使用 Bash 和 `jq`，已选定前台应用并持有设备锁。核对某次搜索的结果时，保存回执并读取其中的文件路径。

```bash
result=$(mobileuse find 登录 --exact) &&
  jq '.data.matches' <<<"$result" &&
  snapshot=$(jq -er '.data.snapshotPath' <<<"$result") &&
  jq '.tree' "$snapshot"
```

需要查看控件当前的子树时，先确认只有一个匹配再展开。

```bash
result=$(mobileuse find --id input_user) &&
  ref=$(jq -er '.data.matches | select(length == 1) | .[0].ref' <<<"$result") &&
  mobileuse tree "$ref" --full --format json
```

再次执行 `find`、`tree` 或 `tree @ref` 都会重新采集。只有直接读取本次 `snapshotPath` 指向的冻结快照才能核对同一次采集。`find` 和 `tree @ref` 保留原有的界面差异基线。

## 结果判断与异常处理

- 零个匹配时，确认当前页面、筛选条件和控件是否已经加载。使用 `--exact` 时还要检查大小写和完整文本。根据页面状态等待或滚动后再查询。
- 唯一匹配时，核对业务内容、可见性、禁用状态和动作。文本节点的点击动作可能属于父控件，沿 `parent` 检查动作归属后选择控件引用。
- 多个匹配时，先在冻结快照中对照父节点、相邻文本和业务区域。例如两个按钮都显示“登录”时，检查目标表单及输入框，再用标识或类名缩小范围。仍有歧义时停止操作，避免直接选择第一项。

遇到 `STALE_REF` 时重新搜索。遇到 `OFFSCREEN` 时先滚动至可见区域再确认。应用退到后台时先恢复前台，出现 `AMBIGUOUS` 时用 `mobileuse apps` 核对进程并显式选择。
