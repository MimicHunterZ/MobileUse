# 免全量编译热执行与 UI 预览采用各端原生热加载

**Status: proposed**

在放弃内嵌 JS 脚本引擎（见 [ADR 0008](0008-drop-embedded-js-engine.md)）后，若后续需要支持 Agent 不经全量工程构建即执行一段新业务逻辑或预览一整棵新 UI 树，MobileUse 采用各平台原生语言的热加载与热重载机制，不再引入脚本语言转译方案，详见讨论草案 [Issue #37](https://github.com/MimicHunterZ/MobileUse/issues/37)。

## 决策

- **Flutter**：直接复用官方 Dart JIT Hot Reload 与 Dart VM Service `evaluate`，SDK 零额外代码。
- **Android**：主机侧 `mused` 缓存宿主工程 compile classpath，调用本机 `kotlinc`/`javac` 与 `d8` 对单文件编译为小型 `.dex` 字节流下发；Android SDK 利用 API 26+ 系统内置的 `dalvik.system.InMemoryDexClassLoader` 加载并执行。
- **iOS**：轻量动态执行复用 `lldb` 的 `expr`；复杂 UI 与 SwiftUI 免全量编译预览仅面向 iOS 模拟器，由主机侧调用 `swiftc` 单文件编译 `.dylib` 并由 SDK 经 `dlopen` 加载。
- **演进位置**：该能力作为第三层后续增强推进，不阻塞交互操控、源码定位、纯反射对象探针与自动放行断点的主线落地。

## 取舍

- **放弃的替代方案**：通过内嵌 JS 引擎拼装 UI 并预览。该方案无法直接驱动 Jetpack Compose、SwiftUI 或 Flutter Widget，且验证后仍需将脚本手工翻译为目标工程语言。
- **代价**：主机侧需要解决 Android Gradle 多模块 classpath（含 Compose 编译器插件）与 Xcode `swiftc` 编译参数的自动提取与缓存；iOS `dlopen` 方案受系统代码签名限制，仅适用于模拟器，真机不提供未签名动态库加载。
