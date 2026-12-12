# SDK 保留完整节点结构，mused 只在展示时折叠

**Status: accepted**

为支持排查控件内部异常，SDK 保留当前已构建的完整节点层级和节点标识，包括 Flutter 的内部 Element，避免按 Widget 白名单或 Inspector 摘要提前删减。

`mused` 默认保留有业务分组意义的自定义组件，在最近保留的父节点上用 `+N folded` 标记折叠数量（见 [ADR 0002](0002-tree-output-and-offscreen-nodes.md)）。Agent 可用 `tree @ref --full` 展开同一份冻结快照，用 `find` 搜索被折叠的节点，引用保持一致。

详细运行时属性由 `props` 按需读取，节点失效时返回失效结果，实时值不改写冻结快照。
