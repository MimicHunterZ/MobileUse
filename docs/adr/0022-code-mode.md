# 0022 在开发机使用 TypeScript 编排 MobileUse 命令

**Status: accepted**

Agent 查找控件、判断匹配结果、发送输入并验证界面变化时，逐条调用工具需要多次模型往返，完整界面和操作回执也会占用模型上下文。代码模式允许 Agent 在一次 CLI 调用中完成这些步骤，只将选定的结果返回给模型。

## 命令编排与应用内求值

新增 `mobileuse run`，接受内联代码、标准输入或 `--file` 指定的脚本。Android、iOS 和 Flutter 共用一套 TypeScript 函数接口，便于跨端复用脚本，避免为三种语言分别维护命令绑定。应用内对象访问和 Kotlin、Swift、Dart 求值继续交给 [`eval`](0008-drop-embedded-js-engine.md)。

脚本与 CLI 共享命令执行逻辑、参数校验和错误回执。脚本直接取得结构化数据，省去逐条启动 CLI、建立连接和解析终端输出的开销。设备、应用和锁按函数参数、CLI 全局参数、环境变量的顺序确定。输入操作由 `mobileuse.input` 提供，按节点操作时显式传入 `.ref`。

项目编译时从 [CLI 命令定义](0021-cli-skill-generation.md)推导脚本接口应覆盖的业务命令。新增业务命令时，若脚本接口缺少对应函数，项目类型检查失败。

## 执行环境与生命周期

每次调用启动独立的 Node.js 子进程执行脚本，直接连接 `mobileuse-daemon`。CLI 父进程负责报告子进程异常退出并统一输出结果。用户代码在独立进程中运行，避免修改 CLI 或常驻守护进程的全局状态。

脚本可使用完整的 Node.js 能力，实际权限由调用方提供的执行环境决定。支持内置模块、本地模块和已安装的第三方依赖。内联代码和标准输入从当前工作目录解析模块，文件脚本从脚本所在目录解析。

脚本结束后释放运行时，变量和模块状态不跨调用保留。持久化运行时需要额外管理会话隔离、权限变化和进程回收。设备锁、SDK 会话、节点引用和对象句柄已有各自的生命周期，由现有机制管理。

## 异步调用与设备调度

在 MobileUse Skill 中说明异步调用规则。Agent 应显式等待每条命令返回的 Promise。有先后依赖的操作逐条 `await`，批量输入使用 `for...of`，避免 `forEach(async ...)` 提前返回。独立任务可用 `await Promise.all(...)` 统一等待。在 `finally` 中解锁时，`try` 内返回异步操作结果应使用 `return await`，确保操作结束后再解锁。

运行时跟踪已发起的 MobileUse 命令，等待它们结束后再报告脚本结果。漏写 `await` 时，后续命令可能在前一条失败前就已入队。脚本结束时统一等待无法恢复原本的先后依赖。自动插入 `await` 也可能改变回调、并发任务和异常处理的执行顺序，因此保留 JavaScript 原生语义。

沿用 [ADR 0014](0014-device-lock-and-command-execution.md) 的设备队列。同一设备上的界面查询、源码定位、求值和输入共享界面状态与会话记录，按队列串行执行。不同设备可并行。各命令独立计算超时，脚本整体执行时间由上层 Agent Harness 控制。

## 实时查询与本地查询

`mobileuse.find()` 每次重新采集完整界面。`mobileuse.tree()` 返回持有完整界面数据的冻结快照，`snapshot.find()` 在本地同步搜索，沿用实时查询的匹配规则。以下脚本只采集一次界面就能检查三个控件。

```ts
const snapshot = await mobileuse.tree()
const login = snapshot.find({ text: "登录" })
const register = snapshot.find({ text: "注册" })
const forgot = snapshot.find({ text: "忘记密码" })

const [button] = login
if (!button || login.length !== 1) {
  return { login, register, forgot }
}

await mobileuse.input.tap(button.ref)
return await mobileuse.find({ text: "首页" })
```

点击前仍会实时复核原控件与落点。点击后的 `mobileuse.find()` 再次采集界面。

差异基线沿用 [ADR 0017](0017-session-node-references.md#操作后的界面差异)。`mobileuse-daemon` 向脚本成功返回无引用的 `tree` 或操作后的全局界面结果时推进基线。即使脚本最终只返回匹配数量，下一次输入仍与该基线比较。`mobileuse.find()`、局部 `tree @ref` 和本地节点查询均保留原基线。

## 结果与失败处理

命令成功时直接返回数据，失败时抛出携带原始错误码和回执的异常。脚本通过 `return` 选择最终返回的 JSON 数据，未显式返回时结果为 `null`。日志写入 `stderr`，`stdout` 只输出一个 [CLI JSON 信封](../../.agents/skills/mobileuse/SKILL.md#输出与退出码)。

语法错误、未捕获的运行时异常和未处理的 Promise 拒绝通过失败信封报告，包含错误信息、脚本位置和此前命令的简要执行记录。保留输入的发送与释放状态、求值的执行状态。已产生的副作用不回滚，执行状态未知的操作不自动重放。

## 脚本静态检查的取舍

`mobileuse run` 使用 Node.js 原生类型擦除执行 TypeScript 脚本，执行前不做类型检查或 Promise 静态检查。这样无需为 CLI 引入额外的编译器和 Lint 运行时依赖，也避免维护复杂的异步分析规则。代价是方法名拼写错误等问题可能在前面的输入已经发送后才暴露。

在 Apple M5、Node.js 24.21.0、TypeScript 7.0.2 上，用包含 `find`、条件判断和 `input.tap` 的短脚本加载 MobileUse 协议与 Node.js 类型声明。每组独立启动进程 30 次，加载脚本并运行 CLI 帮助的中位耗时为 55 ms，先通过 Node.js 启动 `tsc --noEmit` 检查后为 99 ms，增加约 44 ms。该测量用于估算启动开销，未执行设备命令。
