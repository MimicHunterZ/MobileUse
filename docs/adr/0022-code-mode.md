# 0022 在开发机使用 TypeScript 编排 MobileUse 命令

**Status: accepted**

Agent 查找控件、判断匹配结果、发送输入并验证界面变化时，逐条调用工具需要多次模型往返，完整界面和操作回执也会占用模型上下文。代码模式允许 Agent 在一次 CLI 调用中完成这些步骤，只将选定的结果返回给模型。

## 命令编排与应用内求值

[`mobileuse run`](../../.agents/skills/mobileuse/references/run.md) 在 Android、iOS 和 Flutter 上共用一套 [TypeScript 接口](../../packages/cli/src/code-mode/api.ts)，便于复用脚本。脚本与 CLI 共享参数校验、命令执行和错误回执，直接取得结构化数据，省去逐条启动 CLI、建立连接和解析终端输出的开销。应用内对象访问和 Kotlin、Swift、Dart 求值仍由 [`eval`](0008-drop-embedded-js-engine.md) 负责。

## 执行环境与生命周期

每次调用启动独立的 Node.js 子进程，以调用方权限执行脚本。这样脚本可使用完整的 Node.js 能力，既不与 CLI 或守护进程共享全局状态，也无需长期管理脚本会话与权限变化。父进程负责回收和报告异常退出。设备锁、SDK 会话、节点引用和对象句柄仍有各自的生命周期。

## 异步调用与设备调度

运行时跟踪已发起的 MobileUse 命令，等待它们结束后再报告脚本结果。漏写 `await` 时，后续命令可能在前一条失败前就已入队。脚本结束时统一等待无法恢复原本的先后依赖。自动插入 `await` 也可能改变回调、并发任务和异常处理的执行顺序，因此保留 JavaScript 原生语义。

设备调度沿用 [ADR 0014](0014-device-lock-and-command-execution.md)。各命令独立计时，脚本整体时限由上层调用方控制。

## 实时查询与本地查询

`mobileuse.find()` 要读取当前界面。同一时刻的多次搜索可用 [`snapshot.find()`](../../.agents/skills/mobileuse/references/run.md#一次采集多次本地查询) 复用一份冻结快照，操作时仍须复核原控件和落点。

差异基线沿用 [ADR 0017](0017-session-node-references.md#操作后的界面差异)。`mobileuse-daemon` 向脚本成功返回无引用的 `tree` 或操作后的全局界面结果时推进基线。即使脚本最终只返回匹配数量，下一次输入仍与该基线比较。`mobileuse.find()`、局部 `tree @ref` 和本地节点查询均保留原基线。

## 结果与失败处理

[脚本失败](../../.agents/skills/mobileuse/references/run.md#失败处理)时，已执行的命令可能产生了副作用。失败回执保留此前的执行记录、输入的发送与释放状态、求值的执行状态。操作不回滚，执行状态未知时禁止自动重放。

## 脚本静态检查的取舍

`mobileuse run` 使用 Node.js 原生类型擦除执行 TypeScript 脚本，执行前不做类型检查或 Promise 静态检查。这样无需为 CLI 引入额外的编译器和 Lint 运行时依赖，也避免维护复杂的异步分析规则。代价是方法名拼写错误等问题可能在前面的输入已经发送后才暴露。

在 Apple M5、Node.js 24.21.0、TypeScript 7.0.2 上，用包含 `find`、条件判断和 `input.tap` 的短脚本加载 MobileUse 协议与 Node.js 类型声明。每组独立启动进程 30 次，加载脚本并运行 CLI 帮助的中位耗时为 55 ms，先通过 Node.js 启动 `tsc --noEmit` 检查后为 99 ms，增加约 44 ms。该测量用于估算启动开销，未执行设备命令。
