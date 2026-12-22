# 0020 以强类型模块边界收口三端 SDK 协议序列化

**Status: accepted**

## 背景

此前三端 SDK（Android、iOS、Flutter）为防止采集代码手写协议 JSON 或绕过 Schema，在 CI 中维护了黑名单式静态检查脚本（多语言 AST 规则、手写词法扫描与源码字符串键扫描）。这种方式存在三类结构性问题：

1. **模块可见性未收口**：Android `mobileuse-core` 与 `mobileuse-sdk` 通过传递依赖暴露了协议模块的全部公开类型，iOS `MobileUse` 使用 `@_exported import MobileUseProtocol` 且通过 `package` 可见性共享底层帧编码，所有采集器均能接触 RPC 信封与 JSON 编解码入口。
2. **底层 JSON 类型进入公开契约**：全仓库只有宿主节点扩展 `ext` 和运行态对象探针返回值需要动态结构，但 `JsonValue` 与 `.toJson()` 暴露在公开协议层，导致静态扫描不得不为扩展点与求值编码器维护例外白名单。
3. **误报与维护成本高**：词法与正则规则无法理解标识符语义，且覆盖了与协议一致性无关的出口限制，随 SDK 演进不断膨胀。

## 决策

将协议一致性前移到**语言类型系统**与**模块依赖图**，删除协议序列化黑名单脚本与源码字符串键扫描器，确立双端对称的四层模块拓扑与显式动态值容器：

1. **拆分纯 DTO 协议层与内置 Wire 传输层**：
   - **`protocol`（`mobileuse-protocol` / `MobileUseProtocol`）**：仅包含 Schema 生成的纯强类型业务 DTO、协议常量、`HostExtensions` / `ExtValue` 与 `EvalData`。不含任何 RPC 信封类型、JSON 编解码器、`JsonStreamWriter`、`Codable` 或 Flutter 快照解码器。
   - **`core`（`mobileuse-core` / `MobileUseCore`）**：仅依赖 `protocol`（iOS 另依赖 `MobileUseRuntime`），定义强类型服务契约（Android：`UiService`、`EvalService`；iOS：`UiService`）、`NodeProvider` / `NodeAdapter` SPI、`NodeAdapterRunner`、`NodeRegistry`、`CaptureError` / `MobileUseException` 与性能上下文。
   - **`transport`（`mobileuse-transport` / `MobileUseTransport`）**：仅以 `implementation` 依赖 `protocol` 与 `core`。所有 RPC 信封、`JsonValue`、`JsonCodec`、`JsonStreamWriter`、`GeneratedWireCodec`、`GeneratedDispatcher` 与会话实现均收口为 `internal`（禁止 `public` 与 Swift `package` 暴露）。对外仅暴露极窄的强类型启动入口（Android 为 `MobileUseTransport.start`；iOS 为 `SimulatorServer` 与 `MobileUseEvalBridge`）。
   - **采集器与装配壳**：Android `mobileuse-compose`、`mobileuse-flutter` 仅依赖 `mobileuse-core`，`mobileuse-sdk` 以 `implementation` 依赖 `mobileuse-transport` 完成装配；iOS `MobileUseUIKit` 仅依赖 `MobileUseCore`、`MobileUseProtocol`、`MobileUseRuntime`，`MobileUse` 移除 `@_exported import MobileUseProtocol` 并作为薄装配壳注入 `UIKitUiService`。
2. **隔离 Flutter 桥接编解码**：
   - Dart 侧将快照编码函数收紧为库私有 `_encodeSnapshot`，通道与编码统一封装在 `bindSnapshotChannel` 之后。
   - Android `mobileuse-flutter` 与 iOS `mobileuse_flutter` 各自持有独立生成的 `internal` `GeneratedFlutterBridge` 解码器与通道常量，不依赖 `transport` 模块，主协议层不再暴露 `FlutterSnapshotPayload`。
3. **显式收口两处动态数据**：
   - 宿主扩展 `RawNode.ext` 改为不可变容器 `HostExtensions`（值类型为封闭代数类型 `ExtValue`），`NodeMetadataBuilder` 提供类型化 `putExt` 接口，适配器匹配与合并收敛到 `core` 的 `NodeAdapterRunner`（详见 [ADR 0019](0019-node-metadata.md)）。
   - `EvalValue.value` 改为封闭代数类型 `EvalData`（包含显式 `Handle(EvalHandle)` 与 `Summary(EvalValueSummary)` 分支）。Android `EvalEncoder` 留在 `mobileuse-sdk` 产出强类型 `EvalValue`；iOS `EvalEncoder` 随 `SessionObjects` 与 `MobileUseEvalBridge` 迁入 `MobileUseTransport`，以便在进程内直接调用 `internal` 流式编码器写出 UTF-8 内存缓冲区供 `lldb-dap` 读取。
   - Dart 求值通过生成的 `EvalDataWriter` 接收类型化的值和容器操作。生成代码独占缓冲区、JSON 结构校验和最终结果封装。手写遍历逻辑只负责对象分类、循环检测与句柄签发，避免为深层返回值再构造完整的中间树。
4. **验证收口**：
   - 删除协议序列化黑名单检查与字符串键扫描器；保留 `codegen:check`（生成产物漂移检查与 RPC 方法名硬编码检查）、`check:layers`（跨端模块依赖白名单、禁止 `api` 传递 `mobileuse-transport`、Flutter Android 外部依赖镜像校验与 iOS `MOBILEUSE_SINGLE_MODULE` 导入守卫）以及三端多模块构建与协议契约测试。

## 取舍

- **单模块构建下的命名空间隔离与双门禁**：Flutter Android Debug 源码合并编译与 iOS CocoaPods `MOBILEUSE_SINGLE_MODULE` 构建会将多个原生模块合入同一编译单元，无法在单模块模式下阻断 `internal` 互访。因此 Android 强制 `mobileuse-protocol`、`mobileuse-transport`、`mobileuse-flutter` 使用独立包名，iOS 要求全部顶层符号在合并编译下零冲突，且 CI 同时运行多模块编译（守住访问隔离）与 Flutter 单模块桥接检查（守住符号无冲突）。
- **内置采集器对 `HostExtensions` 的语义边界**：不为阻止内置采集器调用 `HostExtensions` 构造器引入双份节点模型或整树拷贝；内置采集器不得将内置协议能力写入 `ext` 作为语义约定由文档与代码审查把关。
- **放弃的替代方案**：继续扩展 AST/词法黑名单并维护豁免列表。该方案无法从根本上阻止采集器接触 `JsonValue` 和 RPC 信封，且持续产生误报和维护成本。
