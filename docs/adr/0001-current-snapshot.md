# 每个 App 只在内存中保留当前快照

> [ADR 0017](0017-session-node-references.md) 替代了当前快照的查询依赖和引用有效期，保留独立的界面差异基线。

`tree @ref` 和 `find` 只依赖当前完整树。为限制常驻进程的内存占用，`mobileuse-daemon` 每个 App 最多缓存一份快照。

压缩 YAML 会省略节点与字段。每次完整采集另存一份 JSON，默认只附文件路径，供 Agent 按需查阅。文件保留期间，旧引用仍按快照生命周期失效。
