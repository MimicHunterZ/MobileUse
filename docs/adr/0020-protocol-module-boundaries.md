# 0020 用类型和模块边界隔离 SDK 协议编解码

**Status: accepted**

## 背景

原先用多语言 AST、词法和字符串扫描阻止 SDK 采集代码手写协议 JSON。Android 的传递依赖和 iOS 的再导出、`package` 可见性仍允许采集器访问 RPC 信封和编解码器。公开模型又暴露 `JsonValue` 与 `toJson()`。每次扩展宿主属性或求值结果都要维护扫描例外，标识符同名还会误报。

## 决策

通过[模块依赖](../../scripts/check-layers.ts)和语言可见性限制调用方。协议层从 [schema](../../protocol/schema/) 生成业务模型，核心层定义服务与采集接口，传输层独占 RPC 信封、编解码和分派。装配入口连接服务与传输，采集器只提供类型化数据。[Flutter 桥接](../../scripts/protocol-compile-probes/)在自己的通道边界处理编解码，无需依赖原生传输层。

两类动态数据各用专用容器，避免将任意 JSON 重新引入公共模型。

- [宿主扩展](0019-node-metadata.md)通过 `HostExtensions` 和 `ExtValue` 传递。
- 求值结果使用 `EvalData`。Android 在 SDK 中构造类型化结果，iOS 将编码器留在传输层，便于直接写出供 `lldb-dap` 读取的 UTF-8 缓冲区。Dart 通过生成的 `EvalDataWriter` 流式编码，手写逻辑负责对象分类、循环检测与句柄签发，避免为深层返回值再构造完整中间树。

## 取舍

- **单模块构建会失去 `internal` 隔离。** 当时 Flutter Android 合并源码，依靠独立包名避免冲突，后由 [ADR 0027](0027-flutter-android-aar.md) 改为两个 AAR。iOS CocoaPods 仍合并编译，需要分别用多模块构建验证访问隔离、用单模块构建排除顶层符号冲突。
- **内置采集器不得借 `ext` 传递内置能力。** 宿主可以使用同名业务键，类型检查无法辨别键的用途。保留语义审查，避免为限制 `HostExtensions` 的构造引入两套节点模型或整树复制。
