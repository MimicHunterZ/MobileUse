# SDK 不内嵌 JS 脚本引擎，改用平台原生对象查改能力

**Status: accepted**

MobileUse 各端 SDK 不内嵌 JavaScript 脚本引擎（如 Android Rhino 或 iOS JavaScriptCore），也不维护跨端共享的 JS 探针 prelude。在线对象状态读取、属性修改与简单方法调用改为按平台采用原生能力，详见讨论草案 [Issue #34](https://github.com/MimicHunterZ/MobileUse/issues/34)。

## 决策

- **Android**：在 SDK 内使用纯 Kotlin 反射实现结构化对象探针（`inspect`、`set`、`call`），支持访问私有字段与方法、跨轮次弱引用对象句柄，以及 `ViewModelStore`、`StateFlow`、`LiveData`、Compose `MutableState`、`RecyclerView.Adapter` 等原生友好展开；需要动态挂载 Java 接口回调时使用标准库 `java.lang.reflect.Proxy`。
- **iOS**：SDK 保持极薄，仅提供轻量 UIKit 属性检查、KVC 与对象内存指针锚点；纯 Swift 业务层与 SwiftUI 状态查改交由主机侧 `mused` 托管的 `lldb` 表达式求值承接。
- **Flutter**：直接复用 Dart VM Service 的 `evaluate`，由 Dart 采集器保留 `@ref` 到运行时对象的弱引用映射，支持与 IDE 及 DevTools 并发连接。
- **宿主扩展**：需要强类型业务状态查询或受控写操作时，继续通过 `MobileUseModule` 暴露专用接口。

## 取舍

- **放弃的替代方案**：在 Android 内嵌 Rhino、在 iOS 自研 `JavaScriptCore + ObjC runtime` 桥并提供统一 JS prelude。该方案在 Android 引入约 1.5 MB 引擎依赖、存在 JS 类型与 Kotlin 语法摩擦及主线程死循环风险；在 iOS 无法覆盖纯 Swift 类型与 SwiftUI 状态，桥接维护成本高；在 Flutter 无法访问 Dart 堆。
- **代价**：核心 SDK 不再提供进程内 `for`/`if` 脚本编排与 JS 拼装新 View 树的能力。列表过滤与条件编排改由主机侧处理；免全量编译的原生代码热执行与 UI 预览另行按原生路线演进（见 [ADR 0010](0010-native-hot-execution-over-script-preview.md)）。若未来出现强脚本诉求，仍可通过 `MobileUseModule` 作为独立可选模块接入，不进入核心 SDK（沿用 [ADR 0004](0004-build-only-integration.md) 的轻接入原则）。
