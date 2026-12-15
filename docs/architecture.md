# MobileUse 架构

MobileUse 在开发机上运行 `muse` 和 `mused`，通过 adb 连接 Android 设备或模拟器。当前支持 Debug App 的 View、Compose 与 Flutter 只读快照。在 macOS 上，`mused` 支持发现 iOS 模拟器上的 Debug 应用并读取 UIKit、[SwiftUI 及混排页面](architecture/ui-snapshot.md#swiftui)，以及通过 `mobileuse_flutter` 接入的 [Flutter 页面](architecture/flutter.md)。

本文是系统架构入口。各层细节分别维护在以下文档中。

| 需要了解 | 入口 |
|---|---|
| 采集时序、节点模型、窗口、混排、坐标和引用 | [UI 快照架构](architecture/ui-snapshot.md) |
| 引擎就绪、Dart 采集、PlatformView 回挂 | [Flutter 快照架构](architecture/flutter.md) |
| 展示树归约、分组与文本去重 | [单次快照压缩](architecture/tree-compression.md) |
| 参数、文件与错误 | [tree 命令契约](commands/tree.md) |
| 方案取舍和实验依据 | [架构决策](adr/)、[Flutter 调研](research/flutter.md)、[快照展示压缩调研](research/tree-output.md) |

## 1. 进程与职责

```mermaid
flowchart TB
    CLI["muse CLI"] -->|"Unix socket"| D
    subgraph Daemon["开发机 · mused"]
        D["命令调度"] --> L["设备锁与队列"]
        D --> R["Registry"]
        R --> S["SnapshotStore（每个 App 一份）"]
        S --> FRef["RefSpace"]
        D --> T["树展示与搜索"]
        D --> A["AppLink"]
    end
    A -->|"adb 转发"| SDK
    subgraph Android["Android App 进程"]
        SDK["SDK 传输和 RPC"] --> U["UiModule"]
        U --> V["ViewProvider"]
        V --> C["ComposeProvider"]
        V --> F["FlutterProvider"]
        F <-->|"MethodChannel"| I["Dart 采集器"]
    end
```

- **`muse`** 每次调用启动一个短进程，解析命令和选项，打印结构化结果。常规命令使用 JSON 信封。`tree` 默认输出带 `snapshotId` 和 `snapshotPath` 的紧凑文本。
- **`mused`** 跨命令维护连接、设备锁、编号和当前快照。它处理通用的树查询、压缩、文件保存与搜索，框架差异留在 SDK。
- **App SDK** 随 Debug 构建接入，在应用进程内读取窗口、视图和框架子树，返回一次完整的 `ui.getTree` 结果。接入边界见 [ADR 0004](adr/0004-build-only-integration.md)，控件能力识别规则见 [ADR 0006](adr/0006-control-capabilities.md)。

## 2. 仓库结构

```text
MobileUse/
├── protocol/                 # 协议 schema（TypeBox，单一真源，含 SDK↔mused 与 CLI↔mused 方法名和参数）+ 代码生成
│   ├── schema/
│   └── codegen/              #   JSON Schema → Kotlin / Swift（轻量自研，零第三方序列化依赖）
├── packages/                 # TypeScript（pnpm workspace）
│   ├── protocol/             #   TS 类型 + 运行时校验
│   ├── rpc/                  #   RPC 引擎、分帧、心跳、取消
│   ├── mused/
│   └── cli/                  #   npm: @mimichunterz/mobileuse，bin: muse
├── sdk/
│   ├── android/              # Gradle 多模块
│   ├── flutter/              # Flutter 插件与 Dart 采集器
│   └── ios/                  # SwiftPM 模块、Debug 自动初始化与生成协议
├── Package.swift             # SPM 要求位于仓库根
├── e2e/                      # 设备端到端测试和离线报告
└── docs/
```

TypeScript 工程使用 Node.js 24+ 和 pnpm workspace，分别用 tsdown、Vitest 和 Biome 完成打包、测试及静态检查。

## 3. 通信与发现

[协议定义](../protocol/schema/) 是两条链路的契约。TypeScript 使用 schema 和运行时校验，Kotlin、Swift 使用生成类型。消息由 4 字节大端长度和 UTF-8 JSON 组成，单帧上限为 [16 MiB](../protocol/schema/common.ts)。

- CLI 通过 `$MUSE_HOME/mused.sock` 访问守护进程。默认目录为 `~/.mobileuse`，权限 `0700`。[客户端](../packages/cli/src/daemon-client.ts) 用启动锁避免并发拉起多个守护进程，连接后校验协议版本。
- [AdbBackend](../packages/mused/src/adb-backend.ts) 通过 `adb track-devices` 跟踪设备。[AppLink](../packages/mused/src/app-link.ts) 按需扫描 `/proc/net/unix`，发现 `mobileuse_<pid>` 后执行 `adb -s <serial> forward tcp:0 localabstract:mobileuse_<pid>`，按目标清理转发。
- 在 macOS 上，[SimctlBackend](../packages/mused/src/simctl-backend.ts) 按需读取 `xcrun simctl list --json`，按 UDID 登记处于 `Booted` 状态的 iOS 模拟器。设备型号来自设备类型，系统版本来自运行时。AppLink 分别保留两类设备的最新列表，合并后统一更新 Registry。并发查询共享一次读取，adb 只扫描 Android 设备。
- Android SDK 在设备上监听 abstract socket，校验对端 uid 为 shell 或 root。设备和应用组成目标 `<deviceId>/<appId>`，多进程时可追加 `:<pid>`。App 连接的生命周期与快照编号进度分开管理。

### 会话与能力

SDK 发出 [`session.hello`](../protocol/schema/session.ts)，声明协议版本、应用、设备、屏幕和模块。以下示例只声明当前 Android 内置的 `ui.getTree`。

```json
{
  "protocol": 1,
  "sdk": {"version": "0.1.0", "platform": "android"},
  "app": {"id": "com.example", "name": "Example", "version": "1.2.3", "pid": 12345},
  "device": {"osVersion": "15", "model": "Pixel 8", "simulatorUdid": null},
  "screen": {"width": 1080, "height": 2400, "unit": "px", "scale": 2.625, "rotation": 0},
  "modules": [
    {"name": "ui", "version": 2, "methods": ["getTree"]}
  ]
}
```

协议兼容时 `mused` 回复 `session.welcome`。版本不兼容时回复 `session.reject` 并关闭会话。调用前检查 `modules`，缺少目标能力时返回 `UNSUPPORTED`。握手里的 `screen` 是初始值，每次 `ui.getTree` 都重新读取。Android 的 `ui` 模块从版本 2 开始支持 `includeWindowFocus`。新版 `mused` 仅向声明版本 2 及以上的模块请求窗口焦点。未请求时 SDK 省略该字段，保持与旧客户端兼容。

`mused` 定期发送 `ping`，SDK 回复 `pong`。SDK 维持单个活跃会话，新连接替换旧会话。心跳超时或连接关闭时，守护进程清理注册信息和转发，作废对应快照。下次访问时重新发现应用。

### 请求与错误

```text
request   {id, method, params?, timeoutMs?}
response  {id, result} | {id, error: {code, message, data?}}
cancel    {id}                             // 取消进行中的请求（如 RPC 超时）
event     {method, params?}                 // 无 id，单向推送（含 ping / pong 心跳）
```

CLI 请求超时时，RPC 层发送取消消息。按 Ctrl+C 退出 CLI 后，`mused` 在连接关闭时取消该连接上尚未完成的请求。取消时机对引用的影响见 [tree 命令契约](commands/tree.md#2-引用与文件)。

SDK 方法使用 `<module>.<method>` 命名。[协议错误码](../protocol/schema/common.ts) 通过 `error.code` 传递，[CLI](../packages/cli/src/exit-codes.ts) 将其映射为退出码。错误响应和命令参数见 [CLI 规范](cli.md)。

## 4. 设备锁与命令调度

`muse devices` 和 `muse apps` 用于发现目标。`muse lock` 返回 `lockId`，调用方通过 `--lock` 或 `MUSE_LOCK` 使用。锁绑定设备，`--app` 选择该设备上的应用。`muse locks` 查询持有情况，`muse unlock` 释放锁。

[LockManager](../packages/mused/src/lock-manager.ts) 在访问目标时校验并续期，按设备串行执行命令。锁到期自动释放。设备已被占用时返回 `DEVICE_BUSY`，持有者信息供调用方判断是否等待或切换设备。

## 5. Android SDK

| 模块 | 职责 |
|---|---|
| `mobileuse-protocol` | 生成的 Kotlin 协议类型及 JSON 编解码 |
| `mobileuse-core` | 传输、RPC 分发、主线程调度、节点注册表和扩展接口 |
| `mobileuse-sdk` | AndroidX Startup、窗口枚举、`UiModule`、View 与无障碍节点 |
| `mobileuse-compose` | 可选的未合并语义树采集和 AndroidView 回挂 |
| `mobileuse-flutter` | FlutterView 识别、引擎通道、子树回填与 PlatformView 回挂 |
| `mobileuse_flutter` | Flutter 开发依赖，集成 Android Debug 源码并注册 Dart 采集器 |

原生宿主通过 `debugImplementation` 接入 SDK，Compose 按需加入，见 [Android 示例](../sdk/android/demo-app/build.gradle.kts)。Flutter 宿主通过[单个开发依赖](../sdk/flutter/README.md)接入。两种形式均要求 Android API 26 及以上。

`MobileUseModule` 向 RPC 路由注册能力。`NodeProvider` 接管框架子树，`NodeAdapter` 描述特定组件。同步遍历与异步回填共享节点模型和编号，SDK 在本次请求结束前完成跨框架拼接，见 [ADR 0005](adr/0005-sdk-subtree-assembly.md)。Android 端的 RPC 生命周期、超时与异步回填由 Kotlin 协程统一管理，见 [ADR 0007](adr/0007-android-coroutines-rpc-lifecycle.md)。

## 6. iOS SDK

| 模块 | 职责 |
|---|---|
| `MobileUseProtocol` | 生成的 Swift 协议类型、常量及 JSON 编解码 |
| `MobileUseRuntime` | ObjC `+load` 自动初始化，在应用入口前启用 SwiftUI 调试记录 |
| `MobileUseCore` | 模拟器 TCP 服务、RPC 会话与超时管理、`NodeRegistry`、跨框架 `NodeProvider` / `NodeAdapter` SPI |
| `MobileUseUIKit` | UIKit 窗口/页面/控件/无障碍采集、遮挡推断及内置 `SwiftUIProvider` |
| `MobileUse` | 聚合接入产物，启动模拟器会话并桥接前后台生命周期 |

[原生 Debug 宿主](../sdk/ios/README.md) 通过 SwiftPM 链接 `MobileUse`，由 [MobileUseRuntime](../sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m) 的 ObjC `+load` 在应用入口执行前启用 SwiftUI 调试记录。已有记录配置由宿主决定。Release 构建不链接 SDK。`MobileUseUIKit` 默认注册 `SwiftUIProvider`，通过 `registerProvider` 和 `registerAdapter` 接入其他框架与自定义 `UIView`。

[Flutter 宿主](../sdk/flutter/README.md) 通过 `mobileuse_flutter` 插件接入。SwiftPM 构建依赖仓库根 Swift 包，CocoaPods 构建将原生 SDK 和插件桥接源码编入同一 Pod，支持动态与静态链接。两种方式共用 [FlutterProvider](architecture/flutter.md#5-ios-回填)，通过 `SnapshotContext.deferReply` 回填各引擎的子树。

应用激活后，[SimulatorServer](../sdk/ios/Sources/MobileUseCore/SimulatorServer.swift) 在模拟器回环地址 `127.0.0.1` 上监听，依次尝试[协议定义](../protocol/schema/common.ts)的端口区间 `27100` 至 `27119`。应用进入后台后关闭监听器和会话。新连接替换旧会话，SDK 在串行队列上处理 RPC 分帧与心跳。

同一台 Mac 上的模拟器共享回环地址。AppLink 按本机端点去重，收到 `session.hello` 后核对平台和已启动模拟器的 `simulatorUdid`，再用目标模拟器的 `launchctl list` 核对应用标识与 PID。匹配后才发送 `session.welcome` 并登记会话。

## 7. 快照与测试

[快照生命周期](architecture/ui-snapshot.md#6-引用与快照生命周期)由 `SnapshotStore` 管理。无引用的 `tree` 触发完整采集，`tree @ref` 从当前快照展开子树。`find` 搜索当前完整树，仅在没有有效快照时触发采集。缓存与输出取舍见 [ADR 0001](adr/0001-current-snapshot.md)、[ADR 0002](adr/0002-tree-output-and-offscreen-nodes.md) 和 [ADR 0003](adr/0003-preserve-ui-node-structure.md)。

`pnpm run check` 运行静态检查、构建、类型检查和测试。以下规则也可单独验证。

- `pnpm run codegen:check` 核对生成产物，检查 SDK 手拼协议 JSON 和 [RPC 方法名硬编码](../protocol/codegen/check-method-names.ts)。内置模块名、方法短名和完整方法名来自[协议定义](../protocol/schema/methods.ts)。新增 `DaemonMethod` 后，若 `mused` 缺少对应分发分支，类型检查会失败。
- `pnpm run check:layers` 按[模块依赖表](../scripts/check-layers.ts)检查 TypeScript 工作区依赖与生产代码导入、Gradle 工程依赖和 SwiftPM 目标依赖。跨包引用使用公开入口，`packages/protocol` 可直接导入 `protocol/schema`。
- `pnpm run check:capabilities` 按 [ADR 0006](adr/0006-control-capabilities.md) 检查 Kotlin、Swift 和 Dart 采集代码中直接根据类名或组件类型写入状态和动作的分支。[检查器](../scripts/check-capabilities.ts) 识别局部类名别名，不追踪跨函数的数据流。

[CI](../.github/workflows/ci.yml) 运行上述检查、Android 协议模块测试、Core、Compose 和 SDK 的 Debug 单元测试、Flutter Dart 静态分析与 Android 桥接编译，以及 SwiftPM 测试。[守护进程契约测试](../packages/cli/src/e2e.test.ts) 通过 Unix socket 逐一验证方法的参数和返回值。Android 从服务注册项加载模块并验证普通和流式分发，iOS 通过 TCP 握手读取实际声明的方法并发起请求。

[Android 与 Flutter 设备端到端用例](../e2e/android.test.ts)和 [iOS 双版本验收](research/ios-validation.md#双版本快照报告)通过真实 CLI 和 Debug App 验证行为。iOS 15.0 的模拟器和真机目标只做编译验证，运行覆盖与开销见[交付记录](research/ios-performance.md)。[离线报告](../e2e/review.mjs) 把同一次采集的 YAML、完整 JSON 与对应设备截图放在一起，按引用查看节点。
