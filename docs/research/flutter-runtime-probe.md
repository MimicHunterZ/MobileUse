# Flutter 运行态对象探针实验

在 Android API 37 与 iOS 26.5 的 arm64 模拟器上，无需运行 `flutter run` 或 `flutter attach`，也无需保留宿主工程源码，`mobileuse-daemon` 即可通过 Dart VM Service 短连接在已接入 `mobileuse_flutter` 的 Debug 应用内执行强类型 Dart 片段。绑定 Flutter 虚拟节点（`@ref`）时自动注入精确运行时类型的 `self`、`state`、`widget` 与 `renderObject`，默认切入 `state` 声明库并支持直接读写私有字段与触发 `state.setState(...)`；开发者启动外部 `flutter attach`（含 DDS 接管与热重载）时，`mobileuse-daemon` 自动跟随 HTTP `302` 重定向并经 `Service` 流探测已有 `compileExpression`，跳过本地编译器直接协同求值。

这是 [#34](https://github.com/MimicHunterZ/MobileUse/issues/34) 与 [#71](https://github.com/MimicHunterZ/MobileUse/issues/71) 的双宿主隔离原型，验证 [ADR 0004](../adr/0004-build-only-integration.md)、[ADR 0008](../adr/0008-drop-embedded-js-engine.md) 与 [ADR 0009](../adr/0009-mobileuse-daemon-managed-native-debugging.md) 下的辅助运行时接入路线。正式实现见 [Flutter 架构](../architecture/flutter.md#6-dart-代码执行eval) 与 [eval 命令契约](../../.agents/skills/mobileuse/references/eval.md)。

## 环境和方法

2026-12-21，Apple Silicon，Flutter `3.47.6`、Dart `3.13.5`（Kernel 二进制格式 `v138`，魔数 `0x90abcdef`）。开发机 FVM 缓存目录同时安装 4 个 Flutter 版本（3 个 Dart `3.11.5` / Kernel `v127` 与 1 个 Dart `3.13.5` / Kernel `v138`）。同一测试应用 `probe_app` 分别以 Debug 构建安装到 Android API 37 模拟器（`android_arm64`）和 iOS 26.5 模拟器（`ios_arm64`），直接以系统命令冷启动（Android `am start`、iOS `simctl launch`），期间不启用 `flutter run`。

1. 应用包含带私有状态 `_count` 与 `_tag` 的 `CounterPage`（`_CounterPageState`）、未在 `main.dart` 导入的业务库 `probe_repo.dart`（单例 `ProbeRepo.instance` 及私有 `_secretCount`），以及进程内桥接库 `probe_bridge.dart`。
2. 零源码阶段（S3）开始前，将开发机上的 `probe_app` 源码目录重命名为隐藏路径，确认原路径不存在后再提取已安装包的 `kernel_blob.bin`（`43,538,816` 字节）、解析其串联 Component 合成临时 `package_config.json`，并启动匹配版本的本机 `frontend_server_aot.dart.snapshot`。
3. 实验客户端每次求值建立独立短连接 WebSocket，在需要时注册 `compileExpression` 服务，调用 VM Service `getObject` 读取桥接单例与一次性钉住条目，将返回值编码为 JSON 字符串后在短连接内直接读取（超长字符串按 32 KB 分片调 `getObject(offset, count)`），结束即关闭连接。
4. 协同阶段（S8）恢复工程目录并启动真实 `flutter attach --debug-uri=<deviceUri>`，探测原 VM Service `/ws` 端点的 HTTP 重定向与 DDS `Service` 事件流，验证未注册本地编译器时的协同求值。

## 架构路线与双模式对照

对照评估过两类替代方案：

- **进程内解释器或反射**：Flutter 禁用 `dart:mirrors`，无法在运行时按名读取业务类、私有成员或构造泛型调用；自研或内嵌 Dart 解释器会随 Dart 语言演进持续滞后，且无法与宿主已编译类共享私有库作用域。
- **仅依赖外部 `flutter run` / `flutter attach`**：要求 Agent 接管宿主启动流程并长期持有本机工程源码，无法覆盖已独立启动或由 CI/人工安装的 Debug 包。

因此采用基于 Dart VM Service 协议的双模式架构：

| 模式 | 触发条件 | 编译器来源 | 工程源码与 `kernel_blob.bin` | 适用场景 |
|---|---|---|---|---|
| 协同模式 | 跟随 302（如有）建连后，`Service` 流已存在 `ServiceRegistered(compileExpression)` | 外部 `flutter run` / `flutter attach` 进程 | 均不需要，支持热重载后的最新代码 | 开发者正在调试或开启热重载的会话 |
| 独立模式 | `Service` 流不存在外部 `compileExpression` | `mobileuse-daemon` 池化托管匹配版本的本机 `frontend_server` | 无需工程源码；按包提取或原地读取 `kernel_blob.bin` 并合成临时 `package_config.json` | 直接冷启动的独立 Debug 安装包 |

## 双端实验结果

| 场景 | Android API 37 与 iOS 26.5 结果 |
|---|---|
| S1 冷启动 VM Service | 无需 `flutter run`，Debug 引擎已自动启动 VM Service（`Service.getInfo().serverUri` 非空，`controlWebServer` 均未触发调用）。Android 经 `adb forward tcp:0 tcp:<devicePort>` 转发后直连，iOS 模拟器直连 `127.0.0.1:<port>` |
| S2 `kernel_blob.bin` 与 FVM 匹配 | 扫描 4 个 FVM 候选 SDK，仅依据 `getVM().version`（`3.13.5`）与 `kernel_blob.bin` 字节 4–7（`v138`）比对各 SDK `platform_strong.dill`，准确排除 3 个 `3.11.5 / v127` 候选并选中 `3.47.6` |
| S3 隐藏工程目录零源码编译 | 不传 `--packages` 时 `frontend_server` 初始化报 `Can't infer a packages file from an input 'package:*' URI`（3 条错误）且表达式编译失败；从 `kernel_blob.bin` 合成 7 个包的 `package_config.json` 后冷初始化 0 错误，连续 5 轮求值全部返回预期值 |
| S4 `@ref` 4 变量绑定与 UI 修改 | 绑定目标后经 `getObject` 解析出 `StatefulElement`、`_CounterPageState`、`CounterPage`、`RenderPhysicalModel`，默认库定位至 `package:probe_app/counter_page.dart`。执行 `state.setState(...)` 将界面更新为 `Updated: 5`；入口 `consumePin` 一次消费钉住条目，`pinCount` 在未调用 `release` 时由 `1` 归零 |
| S5 句柄跨短连接与后缀库匹配 | 后缀 `probe_repo.dart` 唯一命中 `package:probe_app/probe_repo.dart`，签发弱引用句柄 `obj_<32hex>`（类型 `ProbeRepo`）。关闭并新建短连接后传入句柄，自动定位声明库并执行 `self.bump(3)` 返回 `10` |
| S6 大体积分片直读与全边界编码 | `129,781` 字节 JSON 触发 VM Service 摘要截断（初始预览 128 字符，`valueAsStringIsTruncated: true`），按 32 KB 分 4 片经 `getObject` 完整还原。超安全整数（`±9007199254740993`）、`NaN`/`Infinity`/`-Infinity`、循环引用列表、非字符串键 Map 及同 `toString()` 不同对象键 Map 均无损编码 |
| S7 编译错误、运行时异常与释放 | 类型错误触发编译回调失败，VM Service 返回错误码 `113`，映射为 `COMPILE_ERROR`（`not_started`），`finally` 调用 `release` 将 `pinCount` 由 `1` 归零；先写入再抛 `StateError('boom')` 返回 `@Error(UnhandledException)`，映射为 `EVAL_FAILED`（`failed`），入口已消费 `pin` 且先前写入（`_secretCount == 11`）保留 |
| S8 外部 `flutter attach` 协同 | 短连接关闭后，`flutter attach --debug-uri=<deviceUri>` 在 Android（`3,764.4 ms`）与 iOS（`4,014.1 ms`）均附着成功。附着期间探测原端口 `/ws` 返回 HTTP `302` 与 DDS `Location`；连接 DDS 并订阅 `Service` 流收到 `compileExpression(Flutter Tools)` 等 5 项服务。不注册本地服务、不启动本地编译器直接完成求值返回 `11` |

### 耗时基准

`kernel_blob.bin` 大小为 `43,538,816` 字节（`41.52 MiB`）。原型中 iOS 额外拷贝了一份 `kernel_blob.bin`（`22.3 ms`），正式实现改为经 `simctl get_app_container` 原地直读。

| 阶段 | Android API 37 | iOS 26.5 | 说明 |
|---|---:|---:|---|
| 提取/定位 `kernel_blob.bin` | `909.3 ms` | `135.1 ms` | Android 含 `pm path` `34.4 ms` + `adb pull` `621.3 ms` + `unzip` `253.7 ms`（按包指纹缓存复用）；iOS 含 `get_app_container` `112.9 ms` + 拷贝 `22.3 ms` |
| 合成 `package_config.json` | `27.4 ms` | `31.6 ms` | 解析串联 Component 尾部元信息并写入 7 个包配置 |
| `frontend_server` 冷初始化 | `246.2 ms` | `260.6 ms` | `compile <rootLib>` + `accept`，随后进程池复用 |
| 第 1 次 `compile-expression` / 端到端求值 | `22.7 ms` / `30.6 ms` | `22.7 ms` / `35.2 ms` | 含表达式编译与短连接 RPC |
| 第 2～5 次稳态编译 / 端到端求值 | `1.9～2.3 ms` / `4.2～5.1 ms` | `2.2～2.9 ms` / `4.3～5.2 ms` | `frontend_server` 预热后的稳态耗时 |
| `129,781` 字节分 4 片直读 | `4.7 ms` | `2.9 ms` | 每次 `getObject` 读取 32,768 字符 |

## 原型暴露的底层约束与正式实现收敛

S2、S3 对照了 Kernel 格式与包映射。仅用 `PATH` 中的 Flutter 可能选中不兼容的 SDK。即使传入 `--initialize-from-dill <kernel_blob.bin>`，省略 `--packages` 仍会让 CFE 无法从 `package:*` 入口推断依赖。

- **变量绑定。** 首次访问惰性初始化的 `static final` 字段前，`getObject` 返回 `@Sentinel (NotInitialized)`。Dart VM 拒绝 `evaluate.scope` 中含 `__` 的键，`frontend_server` 的 `compile-expression` 按单行读取。DDS 下的 `InstanceRef.id` 只在当前客户端的对象 ID 空间中有效。
- **DDS 接管。** `flutter attach` 调用 `_yieldControlToDDS` 后，`Service.getInfo()` 可能直接返回开发机的 DDS 地址。此时 Android 设备上没有对应端口。DDS 允许不同客户端重复注册 `compileExpression`，原生 VM Service 的冲突错误码 `111` 无法识别这种情况。
- **连接风险。** 对未启用 DDS 的原生 `/ws` 端点发送缺少 `Upgrade: websocket` 的 HTTP GET，`WebSocketTransformer.upgrade` 会抛出未捕获的 `WebSocketException`，导致 `vm-service` 隔离体崩溃。
- **S9 前后台切换。** iOS 模拟器上的后台应用被 RunningBoard 挂起后，继续连接 VM Service 端口并超时关闭，应用回到前台时 `vm-service` 隔离体可能持续断连。Android 实验中后台仍可求值。

S4 的 `consumePin` 和 S6 的分片回读属于原型。现行流程见[目标复核与临时引用](../architecture/flutter.md#目标复核与临时引用)和[执行时序](../architecture/flutter.md#mobileuse-daemon-短连接双模式执行)。

## 命令回归

当时在 Android 与 iOS 模拟器上验证了无绑定、4 变量绑定修改界面且冻结快照不变、`--library` 跨库、跨短连接 `obj_…` 句柄、`>64 KB` 分片直读与全边界编码、错误分类与 `pin` 释放、原生与 Flutter 自动路由及多引擎消歧、Android/iOS 前后台差异，以及与真实 `flutter attach` 的 DDS 302 协同共存和热重载验证。
