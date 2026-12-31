# Android eval 只使用平台类路径，业务对象通过反射访问

**Status: accepted**

[运行态对象探针](0008-drop-embedded-js-engine.md)需要在已连接的应用里查询和修改业务数据。Android [eval](../../.agents/skills/mobileuse/references/eval.md) 只用 Android 平台 API 和 Kotlin 标准库编译片段。Java 和 Kotlin 宿主按 [Debug SDK 接入约定](0004-build-only-integration.md) 集成，无需额外的 Gradle 插件、类路径导出或 APK 校验。

## 依据

导出宿主类路径可以直接导入业务类型，获得编译期类型检查。代价是维护本地类定义与已安装应用的一致性。曾验证的实现会复制整个变体的类和依赖，并为该变体的每个 APK 计算摘要。使用两个大型工程的现有产物测量时，重新导出分别耗时约 4.5 秒和 15～17 秒。应用更新后需要重新准备这些产物。

应用类加载器已经能解析当前进程中的业务类。Agent 可以在同一片段内通过 `app.classLoader` 或已绑定实例的 `javaClass` 查找成员、筛选数据并返回结果。模拟器上重复查找并读取同一字段 10,000 次约需 1.24 毫秒。当前单次命令耗时主要来自开发机编译。[实验方法与数据](../research/android-runtime-probe.md#导出与反射成本)记录了适用范围。

## 影响

片段无法直接导入应用或第三方库类型。[反射辅助函数](../../.agents/skills/mobileuse/references/eval.md#android-原生)在运行时解析名称与重载，修改状态前应先确认所需成员，执行失败不会自动回滚。
