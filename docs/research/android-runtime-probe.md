# Android 运行态对象探针实验

在 API 26 和 37 的 arm64 模拟器上，已启动的 Debug 应用可以直接执行独立编译的 Kotlin 片段。第一次查询时没有快照，也没有传对象。两端都能从进程取得业务单例、筛选数据，再通过节点引用修改同一进程的界面。主要耗时在开发机编译。强类型调用还需要核对本地产物和已安装应用的版本。

这是 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34) 的隔离原型。真实 CLI 负责获取锁、采集树和查找节点。片段传输、对象绑定和结果回读由实验宿主完成，实验时尚未接入正式命令。后续实现见 [eval 命令契约](../../.agents/skills/mobileuse/references/eval.md)。决策见 [ADR 0008](../adr/0008-drop-embedded-js-engine.md)。

## 环境和方法

2026-12-19，SDK 基线 `73ac615`。JDK 21、Gradle 8.14、AGP 8.11.1、Kotlin 2.1.20、Build Tools 36.0.0，宿主 minSdk 26、compileSdk 和 targetSdk 35。每台模拟器只安装一次样例 APK，后续查询期间进程号保持不变。

1. 独立 Debug 应用接入当前 SDK。实验模块通过 [MobileUseContext](../../sdk/android/mobileuse-core/src/main/kotlin/io/github/mimichunterz/mobileuse/core/Services.kt) 取得与 UI 采集共用的 [NodeRegistry](../../sdk/android/mobileuse-core/src/main/kotlin/io/github/mimichunterz/mobileuse/core/NodeRegistry.kt)。页面有一个显示 Pending 的 TextView，业务单例持有三条消息和私有重试计数。
2. 启动应用后，开发机将入口为 `execute(Application, Any?)` 的 Kotlin 文件单独编译为 JAR。用 [D8](https://developer.android.com/tools/d8) 转换，片段 JAR 是唯一程序输入，平台和业务类型作为库或类路径传入。每个片段独立生成单个 DEX。
3. 实验通过 `run-as` 把字节放入样例应用私有目录，在前台 Activity 的主线程读取缓冲区。每次用 [InMemoryDexClassLoader](https://developer.android.com/reference/dalvik/system/InMemoryDexClassLoader) 和宿主父加载器加载同名入口。实验用文件传递字节，加载器直接接收内存缓冲区。API 26 支持单缓冲区构造函数。
4. 无绑定时传入 Application 和空对象。指定节点时核对快照代次、局部编号、实例身份和挂载状态。用独立 `MOBILEUSE_HOME` 的首份快照测试，此时[全局编号与局部编号相同](../../packages/mobileuse-daemon/src/snapshot/ref-space.ts)。后续快照需要由 `mobileuse-daemon` 转换编号。跨次查询用一个弱引用保存宿主单例，实际存活由宿主维持。

## 结果

| 场景 | 两个 API 版本的结果 |
|---|---|
| 首次采集前执行 | 注册表代次为 0。只依赖平台 API 和 Kotlin 标准库的片段，通过类名取得宿主单例并反射读到私有计数 0 |
| 强类型查询 | 不传节点，取得宿主单例。下一片段确认实例与类加载器身份，过滤三条消息得到失败 ID 71、89，调用宿主方法将计数增至 1。另一片段反射读回 1 |
| 绑定真实节点 | `mobileuse find` 在 API 26 得到 `@6`，API 37 得到 `@4`。绑定后把 Pending 改为 Updated。同一引用读出的冻结文本仍为 Pending，落盘文件逐字节不变。重采后找到 Updated |
| 目标失效 | 空句柄、不存在的局部编号、刷新前的代次都在进入片段前被拒绝。第二份快照复用了局部编号。宿主持有的单例仍可查询，计数增至 2 |
| 编译产物与安装版本不一致 | 仅在本地给宿主增加 Java 类。新片段先调用旧版已有的计数方法，再访问新增类。两个系统均抛出 `NoClassDefFoundError`，独立重读确认计数已经从 2 变为 3 |

### 编译类路径

仅提供 `android.jar` 和 Kotlin 标准库时，显式导入业务类 `Inbox` 会在编译时报未解析引用。同一段代码改用应用变体的 [compileClasspath](https://developer.android.com/reference/tools/gradle-api/8.11/com/android/build/api/variant/Component) 或 [ScopedArtifact.CLASSES](https://developer.android.com/reference/tools/gradle-api/8.11/com/android/build/api/variant/ScopedArtifactsOperation) 的 `Scope.ALL` 均能编译运行。

两种来源有实际差异。[Kotlin 插件](https://github.com/JetBrains/kotlin/blob/v2.1.20/libraries/tools/kotlin-gradle-plugin/src/common/kotlin/org/jetbrains/kotlin/gradle/targets/android/AndroidProjectHandler.kt#L250-L265) 将本模块 Kotlin 输出注册为 javac 前生成的字节码。本次 `compileClasspath` 包含这些类，却缺少新增的本模块 Java 类，编译该片段失败。`Scope.ALL` 取得的目录还包括 javac 输出，编译成功。直接编译业务类型需要核对应用变体的实际类产物及其与安装包的关联。片段只依赖平台类型或通过反射访问对象时可以省去业务类型编译依赖。

### 耗时与后续验证

与安装包匹配的三次编译均单独启动 Kotlin 编译器和 D8。基础片段的 Kotlin 编译和 D8 分别为 2.564 秒、0.559 秒，强类型片段用两套类路径分别合计 2.321 秒、2.258 秒。DEX 大小分别为 2,504 和 3,376 字节。首次从内存创建加载器到入口返回，API 26 为 1.236 毫秒，API 37 为 9.874 毫秒。设备计时不含文件、传输、排队和结果编码。未测常驻编译器和复杂工程。

原型未覆盖多模块与构建变体匹配、编译缓存失效、线程调度、超时后的执行状态和加载器释放。绑定对象在片段里是 `Any?`，样例显式转换为 `TextView`。原型未验证虚拟节点解析、自动类型推导和跨会话句柄管理。

## 宿主类路径实验（已移除）

双模式实现保存在 Git 提交 `8f14e19`。以下是该版本的验证结果。当前命令只使用平台类路径，决策见 [ADR 0016](../adr/0016-android-eval-platform-classpath.md)。

在 API 26 的 Demo 中为 Debug 构建增加两个临时渠道变体，启用 Java `BuildConfig`，通过正式 CLI 同时引用该类、应用的 Kotlin `MainActivity` 和依赖模块的 `MobileUseCore`。三个类的加载器均为应用加载器。另一渠道的构建配置在进入片段前被拒绝。

同一渠道的 `BuildConfig` 版本从 1 增加到 2。输出目录保留旧 APK 副本，重新导出后配置只包含当前变体声明的 APK 摘要。以新配置连接旧安装包仍然在执行前拒绝，安装新 APK 后读到 2。此实验验证了增量构建、Java 与 Kotlin 混合输出和跨模块引用。编译器逐次启动，没有复用片段缓存。

## 导出与反射成本

在 Apple M5、JDK 21 上将现有产物传给同一 Gradle 导出任务，按 Gradle 任务报告计时。输入含应用模块编译目录、已有本地模块 JAR 和该变体声明的全部 APK，未包含完整外部依赖。测量不含宿主编译。强制重跑会重新复制类文件并计算所有 APK 的 SHA-256。摘要耗时使用相同文件和算法单独测量。

| 样例 | 应用类文件 | APK | 首次导出 | 强制重跑 | 输入不变 | 单独计算摘要 |
|---|---:|---:|---:|---:|---:|---:|
| Operit | 14,182 | 1 个，160 MiB | 6.32 s | 4.49 s | 0.14 s | 0.46 s |
| Signal | 16,249 | 5 个，合计 2.88 GiB | 21.71 s | 15.28～17.06 s | 0.19～0.28 s | 8.71 s |

API 37 模拟器中对同一 `BadgeTag.label` 做进程内读取，每组 10,000 次，预热后取 18 组中位数。直接读取耗时 0.021 ms，复用 `Field` 耗时 0.473 ms，每次查找字段并读取耗时 1.237 ms。测试只读取内存字段，不包含业务方法内部的计算或 I/O。此前版本测得平台查询 `app.packageName` 后续 5 次完整 CLI 调用的中位数为 2.07 秒，主要开销来自启动编译器和 D8。

## 命令回归

日常回归由 [eval 设备套件](../../e2e/android/eval.e2e.ts)覆盖。用独立应用日志检查执行次数，冻结文件与刷新后的 UI 分别验证写入的影响。并行构建和模拟器启动期间曾出现编译超过默认 10 秒的情况，回执为 `TIMEOUT` 和 `not_started`。非计时用例显式设置 30 秒，执行超时用例单独核对 `unknown` 和应用写入次数。
