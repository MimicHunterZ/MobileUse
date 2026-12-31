## 示例

搜索包含压缩展示中折叠、隐藏和视口外的节点。尚未构建的列表项需先滚动到相应区域。

核对同一次采集时，按以下 Bash 和 `jq` 示例读取回执中的冻结快照。再次运行 `find` 或 `tree` 会重新采集。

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

`find` 和 `tree @ref` 都[保留原有差异基线](tree.md#选择查询范围)。

## 结果判断与异常处理

- 命令成功且 `matches` 为空时，确认当前页面、筛选条件和控件是否已经加载。使用 `--exact` 时还要检查大小写和完整文本。根据页面状态等待或滚动后再查询。
- 唯一匹配时，核对业务内容、可见性、禁用状态和动作。文本节点的点击动作可能属于父控件，沿 `parent` 检查动作归属后选择控件引用。
- 多个匹配时，先在冻结快照中对照父节点、相邻文本和业务区域。例如两个按钮都显示“登录”时，检查目标表单及输入框，再用标识或类名缩小范围。仍有歧义时停止操作，避免直接选择第一项。

命令失败时按[错误码](errors.md)处理。
