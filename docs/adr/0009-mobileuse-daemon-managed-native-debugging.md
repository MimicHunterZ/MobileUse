# 原生调试协议与自动放行断点由 `mobileuse-daemon` 托管

**Status: accepted**

> [ADR 0017](0017-session-node-references.md) 更新了下述调试方案的引用来源。调试器应通过原 SDK 会话核对目标，历史快照只供查阅。

MobileUse 不在 App SDK 内实现断点、单步或栈帧调试器，也不要求 Agent 直接手工操作交互式命令行调试器（如 `jdb`、`lldb` REPL）。微观执行流追踪、免重编动态打日志断点及 iOS 纯 Swift 深度表达式求值统一收口在开发机常驻守护进程 `mobileuse-daemon` 中，通过包装各平台原生调试协议对外提供结构化命令，详见讨论草案 [Issue #36](https://github.com/MimicHunterZ/MobileUse/issues/36)。

## 决策

- **`mobileuse-daemon` 承担调试会话管理**：直接对接 Android JDWP（DAP / JDI）、iOS `lldb-dap` / LLDB API 与 Flutter Dart VM Service，复用 `mobileuse-daemon` 现有的设备锁、PID 发现与标准 JSON 输出，将免重编动态日志封装为**自动放行断点**。
- SDK 负责确认原对象。规划中的 `resolveRef` 入口将会话内的 `@ref` 映射为运行时对象句柄或内存指针，供外部调试器定位同一对象。线程挂起、行号表解析和局部变量读取由调试器负责（见 [Issue #34](https://github.com/MimicHunterZ/MobileUse/issues/34)）。
- **强制防冻结与短会话约束**：Android 采用单线程短暂挂起（`SUSPEND_EVENT_THREAD`）读取栈帧变量，iOS 采用断点回调与 `auto-continue`；所有变量读取逻辑均需在 `finally` 中自动恢复线程，并默认启用命中次数上限、总超时和客户端断开自动清理并 `detach`。

## 取舍

- **放弃的替代方案**：
  - 让 Agent 直接调用裸命令行调试器：多回合交互中出错或遗漏 `continue` 易使 App 永久卡死，终端文本输出脆弱，且与设备锁和 `@ref` 割裂。
  - 在 SDK 进程内自研断点与栈帧调试能力：重复建设平台已有调试设施，难以处理 Kotlin 协程状态机、Swift 值类型与 Dart JIT。
- **代价**：Android JDWP 与 iOS `debugserver` 单进程同时只允许一个调试器附着，在 `mobileuse-daemon` 触发动态追踪的时间窗口内会与 Android Studio / Xcode 调试器互斥，需通过按需短会话用完即 `detach` 降低影响（Flutter Dart VM Service 原生支持多客户端并发，无此限制）；Android 侧若未来需全程与 IDE 并发，可进一步评估 JVMTI `attach-agent` 路线。
