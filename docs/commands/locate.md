# Android 源码定位

先执行 `muse tree`，再执行 `muse locate @12`。命令使用同一设备锁与应用会话，返回引用、快照编号和来源证据。不会重新采集树或按文字、位置寻找替代控件。刷新树后须使用新编号；引用已失效或对象已经销毁时返回 `STALE_REF`。

- **Compose**：在 Debug 宿主按 Compose 版本添加 `debugImplementation("androidx.compose.ui:ui-tooling-data:<版本>")` 并重新启动。SDK 在首次组合前启用检查信息；查询时在宿主的检查表中找同一布局对象，从内向外收集有编译位置的具名调用。优先显示包哈希匹配宿主应用或 Activity 包的候选，其他库与业务包仍会列出。返回文件名、包哈希、行与源码偏移，指的是**调用处**。多个节点可能源自同一行；APK 的编译位置未经本机源码或构建变体验证。
- **XML**（Android 10 / API 29 起）：系统记录的布局资源名表示 View 的膨胀来源。当前资源配置能解析时附 APK 路径。仅当前 ID 在该布局唯一且非 `include` 时返回候选行；运行时 ID 可变，候选行不是创建栈。无 ID、重复 ID、include 根覆盖了 ID 而唯一命中的是子节点，或缺乏行号时仍返回布局资源。
- 动态创建且没有 XML 来源的 View、没有采集表的 Compose 或不支持的节点返回 `kind: unavailable` 并说明原因。iOS SDK 没有此能力，命令返回 `UNSUPPORTED`。不要求开启系统无障碍或连接源码调试器。
