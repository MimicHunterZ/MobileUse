## 光标与选区

在 `AB` 中把光标放在两字母之间，执行 `mobileuse type "你好"` 得到 `A你好B`。选中「你好」后执行 `mobileuse type "上海"`，预期得到 `A上海B`。输入前会结束已有组字并保留编辑器中的组字文字，不代选拼音候选词。替换全文用 [fill](fill.md)。

```sh
mobileuse type "带 空格的文本"
mobileuse type --format json -- "--help"
```

核对实际字段值，应用可能过滤或改写输入。无法定位当前编辑器时，先检查应用前台状态、输入框和焦点。按[输入结果](../SKILL.md#判断输入结果)判断是否已发送。
