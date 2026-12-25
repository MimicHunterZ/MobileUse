# iOS 运行态对象探针实验

在 iOS 16.0 和 iOS 26.5 的 arm64 模拟器上，`mobileuse-daemon` 通过 Xcode 内置的 `lldb-dap` 短会话附着已连接的 Debug 应用，可以直接执行强类型 Swift 片段。无需已有快照，也无需导出宿主工程编译参数或修改业务代码。两端均能直接读写宿主模块内默认 `internal` 的纯 Swift 单例、`struct` 集合与 `private` 属性，也能按内存指针修改已挂载的 `UIView`，且不改写已落盘的冻结快照文件。

这是 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34) 的 iOS 隔离原型，验证 [ADR 0008](../adr/0008-drop-embedded-js-engine.md) 与 [ADR 0009](../adr/0009-mobileuse-daemon-managed-native-debugging.md) 选定的原生调试器托管路线。

## 环境和方法

2026-12-20，SDK 基线 `58ee7f1`。Apple Silicon、Xcode 26.6（`17F113`）、Swift 6.3.3、`lldb-2100.0.17.203`，编译目标 `arm64-apple-ios15.0-simulator`。同一份测试包分别安装到 iOS 16.0 与 iOS 26.5 模拟器，每轮测试期间保持同一进程号。

1. 独立 Debug 应用链接当前 `MobileUse` 包。界面包含一个文本为 `Pending` 的 `UILabel` 和一个 `UIHostingController` 包装的 SwiftUI 按钮。业务层定义不继承 `NSObject`、无 `@objc` 标注的纯 Swift 单例 `ProbeInbox`（含 `private var retryCount = 0` 和三条纯 Swift `struct ProbeMessage` 记录），另起一个常驻 `RunLoop` 的 Swift 工作线程。
2. 真实 CLI 使用独立 `MOBILEUSE_HOME` 获取设备锁，通过 `mobileuse find` 定位 `Pending` 标签并记录落盘快照文件的 SHA-256。
3. 实验客户端通过 stdio 启动 `xcrun lldb-dap`，发送 `initialize`（`pathFormat: "path"`）、`attach`（`pid`、`stopOnEntry: true`）和 `configurationDone`。收到 `stopped` 事件后读取线程栈，选取目标 Swift 栈帧，以 `context: "watch"` 调用 `evaluate`。
4. 进程内桥接函数维护按 `ObjectIdentifier` 去重的弱引用表，将返回值或 `do/catch` 捕获的 Swift `Error` 编码为 UTF-8 JSON 字节缓冲区，向调试器返回 `"<tag>:<ptr>:<len>"`。实验客户端通过 DAP `readMemory` 按地址与字节长度直接读取原始内存，并在 `finally` 中调用 `disconnect`（`terminateDebuggee: false`、`suspendDebuggee: false`）恢复目标进程。

## 结果

| 场景 | 两个系统版本的结果 |
|---|---|
| 纯 Swift 内部与私有成员访问 | 在主线程宿主 `$main` 栈帧求值，无需 `import` 宿主模块即可过滤 `ProbeInbox.shared.messages` 得到失败 ID `71`、`89`，直接读写 `private var retryCount`，并为纯 Swift 单例分配 `obj_…` 弱引用句柄 |
| 指针绑定与实时 `UIView` 修改 | `mobileuse find` 定位标签 `@5`。临时钉住引用并传入内存地址后将文本改为 `Updated`。`detach` 后原 TCP 会话保持连接，原快照文件 SHA-256 不变，重新执行 `mobileuse find "Updated"` 仍命中 `@5` |
| 工作线程栈帧求值 | 选取常驻 Swift 工作线程的 `.swift` 源码栈帧求值，`Thread.isMainThread` 为 `false`，可正常读取业务单例与过滤集合 |
| 大体积结果内存直读 | 构造 2,000 项字符串数组（`73,010` 字节 JSON），经 `readMemory` 一次读回并解析成功，无 LLDB 字符串摘要截断与引号转义损耗 |
| 编译错误与可捕获异常 | 调用不存在的方法在执行前由 `evaluate` 直接拒绝并返回行列号诊断；先递增计数再 `throw` 自定义错误时，外层 `do/catch` 返回错误详情，`detach` 后进程存活且计数写入保留 |
| 硬件陷阱（`EXC_BREAKPOINT`） | 强制解包 `nil!` 触发 `EXC_BREAKPOINT`，LLDB 在会话内自动回卷表达式栈帧，但 `detach` 后内核向进程投递异常信号导致应用退出 |
| 调试器互斥 | 第一个 `lldb-dap` 附着期间启动第二个实例附着同一 `pid`，在 116.2 ms 内失败并返回 `tried to attach to process already being debugged` |
| 前后台状态约束 | 按 `HOME` 退至后台约 2 秒后进程被 RunningBoard 内核冻结，此时借栈求值被 `signal SIGSTOP` 中断；切回前台后再次附着求值与 `mobileuse find` 均恢复正常，进程号与 `@5` 引用未变 |

## 耗时与替代路线取舍

在同一连接进程上连续执行 5 次独立短会话，每次均重新启动 `lldb-dap` 子进程并完整执行附着、求值、内存读取与断开。

| 环境与轮次 | `attach` | `evaluate` | `readMemory` | `detach` | 单次总计 |
|---|---:|---:|---:|---:|---:|
| iOS 16.0 · 首次会话 | 1,157.0 ms | 224.7 ms | 0.2 ms | 8.6 ms | 1,481.8 ms |
| iOS 16.0 · 第 2～5 次 | 606.2～733.4 ms | 161.3～206.3 ms | 0.1～0.2 ms | 8.6～9.6 ms | 870.8～1,010.9 ms |
| iOS 26.5 · 模拟器刚启动首次 | 6,636.8 ms | 1,298.2 ms | 0.9 ms | 21.1 ms | 8,194.7 ms |
| iOS 26.5 · 常规会话 | 1,735.2～4,099.9 ms | 78.9～500.1 ms | 0.2～0.3 ms | 14.4～24.8 ms | 1,921.5～4,629.2 ms |

对照评估过在开发机以 `swiftc -emit-library` 仅依赖平台 SDK 编译动态库并由应用 `dlopen` 的路线：该路线虽不挂起进程且不占用调试通道，但纯 Swift 类型不生成 Objective-C 方法表与 KVC 元数据，标准库 `Mirror` 仅支持对已有实例做只读属性遍历，无法获取纯 Swift 单例、修改字段或按名调用纯 Swift 方法；若改为提取宿主构建目录的 `.swiftmodule` 搜索路径，则会引入跨模块编译参数耦合且仍无法访问宿主 `private` 成员。`lldb-dap` 直接从宿主二进制关联的调试信息恢复模块上下文，保持了宿主只接入 Debug SDK 的边界。

## 正式实现的跨边界约束

- **三段式时序与心跳暂停**：进程被 LLDB 挂起期间无法响应 TCP 请求，也无法回复心跳 `pong`。`mobileuse-daemon` 须在附着前通过 SDK RPC 完成目标校验与强引用钉住，附着前暂停该连接的心跳超时计时，在 `finally` 完成 `detach` 后再恢复心跳并通知 SDK 释放钉住引用。
- **前台检查**：受 iOS 后台进程内核冻结限制，iOS `eval` 在发起前须核对 `app.foreground === true`，后台状态直接返回 `APP_NOT_FOREGROUND` 与 `not_started`。
- **栈帧选取与常驻工作线程**：空闲线程栈顶的系统 C 帧和无源行号的合成 `thunk` 帧缺少宿主 Swift 模块导入上下文。主线程优先选取非 SDK 的 `.swift` 源码帧或宿主 `.app/` 内的 `$main` 帧；SDK 内部常驻一个休眠的 Swift 工作线程（采用信号中断安全的睡眠循环，避免 `ptrace` 寄存器恢复触发 `CFRunLoop` Mach 端口陷阱），为 `--thread worker` 提供稳定的 Swift 编译单元栈帧。
