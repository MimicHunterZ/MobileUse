# Android 源码定位

先执行 `muse tree`，再执行 `muse locate @12`。命令要求目标应用在前台，使用同一设备锁与应用会话，返回引用、快照编号和来源证据。不会重新采集树或按文字、位置寻找替代控件。刷新树后须使用新编号；引用已失效或对象已经销毁时返回 `STALE_REF`。

- **Compose**：在 Debug 宿主按 Compose 版本添加 `debugImplementation("androidx.compose.ui:ui-tooling-data:<版本>")` 并重新启动。SDK 在首次组合前启用检查信息；查询时在宿主的检查表中找同一布局对象，从内向外收集有编译位置的具名调用。优先显示包哈希匹配宿主应用或 Activity 包的候选，其他库与业务包仍会列出。返回文件名、包哈希、行与源码偏移，指的是**调用处**。多个节点可能源自同一行；APK 的编译位置未经本机源码或构建变体验证。
- **XML 源码**：安装使用 [Debug 构建插件](../../sdk/android/README.md#debug-xml-源码位置) 构建的 App 时，SDK 优先读取 View 的有效来源标记，API 26 起可用。返回 APK 资源名、拥有者（宿主 Gradle 模块或 AAR 坐标）、相对于该拥有者的 XML 路径，以及开标签的原始行。独立生成布局指向生成后的 XML，不猜它的模板。这个位置不是 APK 内的 XML 路径。
- **XML 系统反查**：没有可信标记时，Android 10 / API 29 起查 View 的膨胀布局。当前资源配置可解析时附 APK 路径；仅当 ID 在该布局有唯一合适的控件声明时才附候选行。业务标签 `<tag>` 的键不参与控件匹配。这是包内编译行号，不保证等于源码开标签，也不识别 AAR 归属。API 26–28 在无可信标记时返回不可用。
- 动态创建且没有 XML 来源的 View、没有采集表的 Compose 或不支持的节点返回 `kind: unavailable` 并说明原因。Android 上的 Flutter 节点在宿主挂载期间返回不可用，宿主移除或引擎解绑后原引用返回 `STALE_REF`。iOS SDK 没有此能力，命令返回 `UNSUPPORTED`。不要求开启系统无障碍或连接源码调试器。
