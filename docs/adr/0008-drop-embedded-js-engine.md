# 运行态对象探针支持实时检查与原生代码执行

**Status: accepted**

> [ADR 0017](0017-session-node-references.md) 将节点引用的有效期从单次采集改为原实例在 SDK 会话中的生命周期。独立对象句柄的规则保持不变。

Agent 需要在一次查询中访问业务单例、过滤集合、关联多个对象，或直接检查界面节点。逐字段往返会传输大量无关数据，几次读取之间应用状态也可能改变。我们保留 SDK 不内嵌 JavaScript 引擎的决定，将原先单独规划的原生代码执行纳入[运行态对象探针](../../GLOSSARY.md#运行态对象探针)。Android 已提供 [eval](../../.agents/skills/mobileuse/references/eval.md)，只读检查与其他平台进度见 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34)。

## 决定

- `inspect` 提供只读检查。按节点查询时合并原 `props` 的实时 UI 属性，保留框架对布局、语义、组合参数等信息的解释。普通检查不要求编译用户代码。查询采集时的属性仍用[冻结快照](0003-preserve-ui-node-structure.md)。
- `eval` 在目标应用进程内执行原生代码，支持条件、循环、查询、修改与方法调用。未指定对象时可直接访问代码可达的类、单例或服务，无需先采集树。显式指定节点或对象句柄时，在执行前核对所属会话与目标有效性。绑定失败即报错，禁止改为无绑定执行。
- 两个入口共用对象解析。`@ref` 绑定原会话中的实例，虚拟节点由对应框架解释。普通对象可返回句柄供后续检查。读取实时值和执行代码都不改写已保存的界面记录。
- 编译失败与开始执行后的异常必须区分。片段可能在抛错前已写入业务状态，超时或断连也可能发生在执行中。只要可能已执行就不自动重放。

## 平台路线

- **Android** 使用框架 API 和反射检查对象。开发机将 Kotlin 片段编译为 DEX，Debug 应用以宿主类加载器为父加载器在内存中加载。编译只依赖平台 API 和 Kotlin 标准库，业务类型通过反射访问。类路径取舍见 [ADR 0016](0016-android-eval-platform-classpath.md)。
- **iOS** 由 SDK 提供轻量 UIKit 检查、KVC 和对象定位，纯 Swift 求值交给 [`mobileuse-daemon` 托管的 LLDB](0009-mobileuse-daemon-managed-native-debugging.md)。
- **Flutter** 在目标 isolate 中通过 Dart VM Service 求值，由 Dart 侧关联运行时实例。需要有可用的[表达式编译服务和库上下文](../research/flutter.md)。

## 取舍

原方案用 Android 反射执行单次操作，由主机编排过滤和条件判断。反射仍适合查看私有字段和探索未知类型，复杂查询可直接在应用内计算并返回所需结果。代价是管理编译环境、执行线程和对象生命周期，业务成员的类型和签名要在运行时确认。一次调用不提供事务隔离或自动回滚。

内嵌脚本引擎还需要维护语言桥接。原方案在 Android 增加约 1.5 MB 的引擎依赖，存在脚本类型与 Kotlin 类型转换问题。iOS 的 Objective-C 桥难以覆盖纯 Swift 类型，原生侧脚本引擎也无法直接访问 Dart 堆。宿主扩展能力通过 `NodeProvider`、`NodeAdapter` 与运行态对象探针提供。[UI 预览](0010-native-hot-execution-over-script-preview.md)另行处理渲染、截图与清理。
