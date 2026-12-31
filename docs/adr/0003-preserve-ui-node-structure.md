# SDK 保留完整节点结构，mobileuse-daemon 只在展示时折叠

**Status: accepted**

> [ADR 0017](0017-session-node-references.md) 将在线展开和搜索改为每次读取当前界面。完整保留节点、仅在展示时折叠的规则继续有效。

为支持排查控件内部异常，SDK 保留当前已构建的完整节点层级和节点标识，包括 Flutter 的内部 Element，避免按 Widget 白名单或 Inspector 摘要提前删减。

按 [ADR 0002](0002-tree-output-and-offscreen-nodes.md)，守护进程只在展示时折叠。复查同一次采集的层级需读取该次的 [`snapshotPath`](../../.agents/skills/mobileuse/references/tree.md#读取冻结快照)。

Flutter 直接遍历已挂载的 Element，结合 RenderObject 几何、语义和命中测试补全节点。Inspector 摘要树会漏掉遮罩等内部节点，无法仅靠摘要还原遮挡关系。详见[弹窗对照实验](../research/flutter.md#43-弹窗场景实测摘要树)。

[对象探针](0008-drop-embedded-js-engine.md)另行处理实时属性。节点失效时明确报错，实时值不改写冻结快照。
