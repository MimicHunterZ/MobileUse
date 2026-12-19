# 源码定位

先执行 `muse tree`，再执行 `muse locate @12`。执行时须持有目标设备的有效锁，应用须保持前台并沿用采集时的连接。仅解锁再加锁会保留当前快照。命令返回引用、快照编号和来源证据。不会重新采集树或按文字、位置寻找替代控件。刷新树后须使用新编号；引用已失效或对象已经销毁时返回 `STALE_REF`。

## iOS 模拟器

按[接入说明](../../sdk/ios/README.md#源码定位)选择需要的位置来源。命令返回 `ref`、`snapshotId` 和 `location`。行列从 1 开始。

| `location.kind` | 证据与含义 |
|---|---|
| `swiftUI` | `sourcePath` 相对于打标时的源码根，`line`、`column` 为原始调用的行和 UTF-8 字节列，`call` 为构造名称。表示最近带标记的 SwiftUI 调用。框架内部节点可能继承外层调用，循环创建的多个实例也可共享同一行 |
| `interfaceBuilder` | `sourcePath` 为原始 Storyboard 或 XIB 的相对路径，`line` 为开标签起始行，`objectId` 为文档内对象 ID。同一个 XIB 的多次实例化指向同一声明 |
| `uiKit` | `calls` 按从内到外的顺序列出创建时可解析的应用调用帧，每帧包含构建时路径、行号和符号。可能包含工厂、框架和初始化调用。组件复用后仍指向首次构造，属性写入另行追踪 |
| `unavailable` | `reason` 说明缺少标记、创建记录、可解析行号或当前节点没有可用来源。SDK 未声明定位能力时，命令返回 `UNSUPPORTED` |

SwiftUI 查询返回采集时的调用位置。宿主仍挂载时，点击引起的视图更新保留旧引用的结果。重新采集树后使用新引用。UIKit 按原对象查询自身证据，仍存活的离屏视图也可查询，包括 Flutter 移出窗口的原生视图。查询外层 SwiftUI 调用时请使用对应的 SwiftUI 引用。

## Android

- **Compose**：在 Debug 宿主按 Compose 版本添加 `debugImplementation("androidx.compose.ui:ui-tooling-data:<版本>")` 并重新启动。SDK 在首次组合前启用检查信息；查询时在宿主的检查表中找同一布局对象，从内向外收集有编译位置的具名调用。优先显示包哈希匹配宿主应用或 Activity 包的候选，其他库与业务包仍会列出。返回文件名、包哈希、行与源码偏移，指的是**调用处**。多个节点可能源自同一行；APK 的编译位置未经本机源码或构建变体验证。
- **XML 源码**：安装使用 [Debug 构建插件](../../sdk/android/README.md#debug-xml-源码位置) 构建的 App 时，SDK 优先读取 View 的有效来源标记，API 26 起可用。返回 APK 资源名、拥有者（宿主 Gradle 模块或 AAR 坐标）、相对于该拥有者的 XML 路径，以及开标签的原始行。独立生成布局指向生成后的 XML，不猜它的模板。这个位置不是 APK 内的 XML 路径。
- **XML 系统反查**：没有可信标记时，Android 10 / API 29 起查 View 的膨胀布局。当前资源配置可解析时附 APK 路径；仅当 ID 在该布局有唯一合适的控件声明时才附候选行。业务标签 `<tag>` 的键不参与控件匹配。这是包内编译行号，不保证等于源码开标签，也不识别 AAR 归属。API 26–28 在无可信标记时返回不可用。
- 动态创建且没有 XML 来源的 View、没有采集表的 Compose 或不支持的节点返回 `kind: unavailable` 并说明原因。Android 上的 Flutter 节点在宿主挂载期间返回不可用，宿主移除或引擎解绑后原引用返回 `STALE_REF`。不要求开启系统无障碍或连接源码调试器。
