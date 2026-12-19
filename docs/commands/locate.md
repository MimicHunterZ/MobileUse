# 源码定位

从 `muse tree` 或 `muse find` 取得引用后执行 `muse locate @12`。查询需要设备锁、前台应用和原 SDK 会话，返回 `ref` 和 `location`。SDK 复核原目标，按框架需要重读界面，不发布新的快照文件或差异基线。行列从 1 开始。

## 证据来源与引用

成功定位后，`location.resolution` 标明取证方式。两种方式都先复核[原目标](../adr/0017-session-node-references.md)。

| 值 | 查询行为 |
|---|---|
| `snapshot` | SwiftUI 和 Flutter 从本次复核原控件时采集的源码标记取证 |
| `live` | Compose、Android View、UIKit 按原对象取证。列表复用时，同一实例可能已经显示其他内容。创建栈反映对象首次创建时的调用 |

已确认目标但缺少出处时返回 `kind: unavailable` 和 `reason`。原实例已销毁或会话已结束时返回 `STALE_REF`。暂时无法确认目标时返回 `NOT_HITTABLE`，多个候选返回 `AMBIGUOUS`。SDK 未声明定位能力时返回 `UNSUPPORTED`。

Compose、SwiftUI、Flutter 的 `location.calls` 是非空的调用位置列表。每项包含文件 `file`、行号 `line` 和调用名称 `call`。节点可以共享同一行，调用位置与函数定义、事件处理函数及属性修改位置分别表述。

## Flutter

Android 和 iOS 模拟器共用 [Flutter Debug 插件](../../sdk/flutter/README.md)。启用 Widget 创建追踪后，`kind: flutter` 按 Element 层级由内向外列出目标自身和所有具有创建位置的本地祖先。每项保留 Flutter 报告的文件 URI、列号 `column`、本地创建标记 `local` 以及与目标相隔的层数 `depth`。只有 `depth: 0` 表示目标自身。目标的位置缺失时可以直接从祖先开始，重复调用保留各自的层数。

例如查询按钮内的 `InkWell` 可以同时获得框架创建该节点的位置、外层按钮和商品卡片的应用调用位置。查询嵌入的原生子控件时使用其平台的定位规则。未开启创建追踪或没有可用位置时返回 `unavailable`。

## iOS 模拟器

按[接入说明](../../sdk/ios/README.md#源码定位)选择需要的位置来源。

| `location.kind` | 证据与含义 |
|---|---|
| `swiftUI` | `calls` 包含最近一次带标记的 SwiftUI 调用。文件名相对于打标时的源码根，`column` 为 UTF-8 字节列。框架内部节点可能继承外层调用，循环创建的多个实例也可共享同一行 |
| `interfaceBuilder` | `sourcePath` 为原始 Storyboard 或 XIB 的相对路径，`line` 为开标签起始行，`objectId` 为文档内对象 ID。同一个 XIB 的多次实例化指向同一声明 |
| `uiKit` | `calls` 按从内到外的顺序列出创建时可解析的应用调用帧，每帧包含构建时路径、行号和符号。可能包含工厂、框架和初始化调用。组件复用后仍指向首次构造，属性写入另行追踪 |

SwiftUI 分支重建后，执行 `find` 或 `tree` 取得新控件的引用。源码行只说明创建位置。多个实例可以来自同一行。UIKit 按原对象查询自身证据，外层 SwiftUI 声明需要对应的 SwiftUI 引用。

## Android

- **Compose**：在 Debug 宿主按 Compose 版本添加 `debugImplementation("androidx.compose.ui:ui-tooling-data:<版本>")` 并重新启动。SDK 在首次组合前启用检查信息；查询时在宿主的检查表中找同一布局对象，从内向外收集有编译位置的具名调用。优先显示包哈希匹配宿主应用或 Activity 包的候选，其他库与业务包仍会列出。返回文件名、包哈希、行与源码偏移，指的是**调用处**。多个节点可能源自同一行；APK 的编译位置未经本机源码或构建变体验证。
- **XML 源码**：安装使用 [Debug 构建插件](../../sdk/android/README.md#debug-xml-源码位置) 构建的 App 时，SDK 优先读取 View 的有效来源标记，API 26 起可用。返回 APK 资源名、拥有者（宿主 Gradle 模块或 AAR 坐标）、相对于该拥有者的 XML 路径，以及开标签的原始行。独立生成布局指向生成后的 XML，不猜它的模板。这个位置不是 APK 内的 XML 路径。
- **XML 系统反查**：没有可信标记时，Android 10 / API 29 起查 View 的膨胀布局。当前资源配置可解析时附 APK 路径；仅当 ID 在该布局有唯一合适的控件声明时才附候选行。业务标签 `<tag>` 的键不参与控件匹配。这是包内编译行号，不保证等于源码开标签，也不识别 AAR 归属。API 26–28 在无可信标记时返回不可用。
- 动态创建且没有 XML 来源的 View、没有采集表的 Compose 或不支持的节点返回 `kind: unavailable` 并说明原因。不要求开启系统无障碍或连接源码调试器。
