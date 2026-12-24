# iOS 模拟器只读快照交付记录

[版本验收 #28](https://github.com/MimicHunterZ/MobileUse/issues/28) 在 `codex/ios-readonly-snapshot-12` 的 `0770f8e` 上增加验收计时。两台模拟器共 44 次无引用的 `tree` 均返回完整快照。万行懒加载列表的主线程重复采集中位耗时均超过 60 Hz 的单帧间隔（约 16.7 ms），连续刷新可能打断渲染。

按[现行查询规则](../../.agents/skills/mobileuse/references/tree.md#选择查询范围)，`tree`、`find` 和 `tree @ref` 每次都会完整采集。只需复查同一时刻的数据时，直接读取该次结果的 `snapshotPath`，避免重复采集。

环境为 Apple M5、macOS 26.5、Xcode 26.6（17F113）、iOS SDK 26.5、Swift 6.3.3、Python 3.15、Node.js 24.21.0、pnpm 12.11.2、JDK 21。下方原交付数据对应 [16.0 历史记录](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/e2e/mobileuse-ios-16.0-performance.json) 与 [26.5 历史记录](https://github.com/MimicHunterZ/MobileUse/blob/b546f38235429885b5aa418515ab63003ee1c0cc/e2e/mobileuse-ios-26.5-performance.json)。两种机型、模拟器调度和系统缓存都会影响耗时。数据用于同一示例回归，不设性能门槛。

## 统一动作和页面摘要复测

2026-12-16，在 iPhone 17 Pro 模拟器上交替安装 `b546f38` 和工作区的同源 Performance 宿主，使用同一新版 CLI。按基线、新版、新版、基线和相反顺序各执行一轮。每次启动后以 [performance.py](../../e2e/ios/performance.py) 采集 11 次，排除首次后每版每场景 40 次。以下为 P50 / P95，单位为毫秒。稳定页和列表在两版分别保持 155 和 254 个节点。

| 场景 | 基线主线程 | 新版主线程 | 基线 CLI | 新版 CLI |
|---|---:|---:|---:|---:|
| 稳定页 | 5.20 / 7.25 | 6.21 / 8.05 | 81.18 / 93.31 | 79.40 / 91.69 |
| 万行列表 | 9.95 / 11.38 | 9.55 / 11.58 | 84.12 / 89.54 | 84.82 / 99.02 |

主线程分批耗时波动明显，稳定页前两批基线的合并中位数为 2.37 ms，新版为 6.52 ms，调换运行顺序后差距缩小。使用同工具链重建基线，UIKit、SwiftUI、混排 Debug 包分别增加 16,720、16,704、16,656 B。Release 和未链接对照包大小与历史记录一致。

这轮复测的原始记录见 [iOS 16.0](https://github.com/MimicHunterZ/MobileUse/blob/405cf7c48fda3a313fc9523d4b2659cc403ee7a7/e2e/mobileuse-ios-16.0-performance.json) 和 [iOS 26.5](https://github.com/MimicHunterZ/MobileUse/blob/405cf7c48fda3a313fc9523d4b2659cc403ee7a7/e2e/mobileuse-ios-26.5-performance.json)。真实应用对照见[统一动作与页面摘要验收](tree-output.md#统一动作与页面摘要验收)。以下各节保留最初交付时的测量。

## 冷启动与持续渲染

[同源 SwiftUI 宿主](../../demos/ios/Sources/Host/Performance.swift)按下表顺序分组运行，每组 3 次独立进程，表中取各列中位数。冷启动从调用 `xcrun simctl launch` 到页面出现后第一次 `CADisplayLink` 回调，包含命令、系统调度和进程启动时间。进程每次重新创建，系统缓存保留。

每次以 60 Hz 为目标更新帧序号和 8 行文字共 180 次。墙钟时间取首末回调之差，CPU 时间取 `CLOCK_PROCESS_CPUTIME_ID` 差值，覆盖应用全部线程。此阶段没有请求快照。回调次数和时长反映更新节奏，未测量 GPU 实际呈现帧数。

| iOS | Debug 配置 | 冷启动 ms | 180 次更新 ms | 进程 CPU ms | 更新结束时峰值 RSS MiB |
|---|---|---:|---:|---:|---:|
| 16.0 | 未链接 | 265.85 | 2997.83 | 385.25 | 123.75 |
| 16.0 | 链接，记录设为 0 | 251.01 | 2996.84 | 406.22 | 123.86 |
| 16.0 | 链接，默认记录 | 262.76 | 2997.60 | 457.37 | 123.02 |
| 26.5 | 未链接 | 367.73 | 3000.02 | 543.36 | 148.47 |
| 26.5 | 链接，记录设为 0 | 341.22 | 3000.05 | 578.66 | 154.20 |
| 26.5 | 链接，默认记录 | 320.92 | 3000.04 | 596.71 | 154.52 |

同一链接产物默认记录与关闭记录相比，180 次更新的 CPU 时间中位数在 16.0 增加 51.15 ms，在 26.5 增加 18.05 ms。各组启动时间有波动，分组顺序固定，启动差值仅作观察。

## 采集、编码和传输

对默认记录组的第一个进程，在第 180 次更新后采集稳定页面。另起进程测试含 10,000 行数据的 `LazyVStack` 初始视口。每个场景先采一次，再连续刷新 10 次，检查不同的快照编号和同一份文件中的文字、屏幕单位与行数。两版列表都读到 17 个已构建行，测量范围限于已构建内容。

表中各耗时依次为首次值和后 10 次中位数。主线程从进入 `MobileUseUIKit.getTree` 到返回，后台编码只计 `encodeTreeResponse`。CLI 耗时从启动 Node 子进程到解析压缩 JSON，含设备查询、RPC、发布文件与输出，连接和锁已建立。响应帧含 4 字节长度头与 UTF-8 JSON，随请求编号长度变化，不含请求、心跳和 TCP 头。峰值 RSS 取进程启动到最后一次编码结束时 `getrusage(RUSAGE_SELF)` 的 `ru_maxrss`，包括应用自身内存。

| iOS | 页面 | 视图节点 | 主线程 ms | 编码 ms | CLI ms | 响应帧 B | 峰值 RSS MiB |
|---|---|---:|---:|---:|---:|---:|---:|
| 16.0 | 稳定页 | 130 | 34.45 / 10.92 | 2.38 / 3.69 | 115.58 / 90.25 | 36695–36696 | 128.14 |
| 16.0 | 万行列表 | 219 | 61.85 / 18.38 | 3.91 / 3.60 | 145.38 / 90.44 | 64852–64853 | 129.27 |
| 26.5 | 稳定页 | 155 | 86.93 / 10.10 | 1.98 / 2.56 | 163.16 / 78.75 | 46032–46033 | 160.31 |
| 26.5 | 万行列表 | 254 | 86.43 / 16.82 | 3.14 / 3.80 | 162.39 / 86.98 | 75086–75087 | 159.88 |

## 包体与 Release 隔离

[构建脚本](../../e2e/ios/startup.py)使用 SwiftPM、arm64 模拟器目标、`-dead_strip` 和本地签名，接入版另加 `-ObjC`。下表按未加计时的同源宿主 `.app` 内文件大小求和，单位为字节，增量只对比两个 Debug 构建。

| 宿主 | Debug 未链接 | Debug 已链接 | 增量 | Release 未链接 |
|---|---:|---:|---:|---:|
| UIKit | 115421 | 1601501 | 1486080 | 109885 |
| SwiftUI | 119461 | 1610965 | 1491504 | 95701 |
| 混排 | 401437 | 1879981 | 1478544 | 283917 |

三种 Debug 接入版均保留自动初始化入口。未接入版与 Release 均未检出 MobileUse 符号、库依赖或 `SWIFTUI_VIEW_DEBUG` 字符串。另在两台模拟器启动性能宿主，用 `lsof` 按 PID 核对，只有已链接的 Debug 进程存在 TCP 监听。

## 构建与运行覆盖

| 环境 | 结果 |
|---|---|
| macOS | Swift 构建和 5 项测试通过。变更的 Swift 文件经 SourceKit-LSP 检查，0 错误、0 警告 |
| iOS 15.0 | 仅编译 arm64 模拟器与真机目标。两组各 16 个对象的 `LC_BUILD_VERSION` 均为 `minos 15.0` |
| iOS 16.0、26.5 | [双版本报告](ios-validation.md#双版本快照报告)各保留 20 份真实 CLI 快照、截图及 47 条独立输入，预测一致 43/47、46/47。复核了两台模拟器与 Android 并存、无 adb、锁与连接隔离、两版刷新取消、超时、前后台恢复与进程重建 |
| Android API 37 | `MobileUse_API37` 只读无快照实例，协议测试与 Debug 构建通过，默认 View 和 Compose 设备测试 21/21 |
| 工作区 | `pnpm run check` 通过，Kotlin 和 Swift 协议生成一致，TypeScript 构建、类型检查与 40 项测试通过。Biome 报告本地 6 份 HTML 超过配置的 1 MiB，未对这些文件执行静态检查 |

从仓库根目录执行以下命令。模拟器运行步骤见 [iOS SDK 开发验收](ios-validation.md)，依次执行双版本快照、设备隔离、生命周期和[性能脚本](ios-validation.md#性能与交付验收)。Android 测试选择已启动的 API 37 模拟器，设备隔离步骤复用安装好的 Debug demo。

```sh
pnpm run check
swift build
swift test
sim=$(xcrun --sdk iphonesimulator --show-sdk-path)
dev=$(xcrun --sdk iphoneos --show-sdk-path)
swift build --triple arm64-apple-ios15.0-simulator --sdk "$sim" --scratch-path .build/lsp-ios -Xcc -isysroot -Xcc "$sim"
swift build --triple arm64-apple-ios15.0 --sdk "$dev" --scratch-path .build/device-ios -Xcc -isysroot -Xcc "$dev"
for root in .build/lsp-ios .build/device-ios; do
  for object in "$root"/debug/MobileUse*.build/*.o; do xcrun vtool -show-build "$object"; done
done
(cd sdk/android && ./gradlew :mobileuse-protocol:test :mobileuse-core:assembleDebug :mobileuse-sdk:assembleDebug :demo-app:assembleDebug)
pnpm e2e android --device "<Android 设备 ID>"
```

本机另用 `lsp-diagnostics` 检查变更的 Swift 文件。先按上节构建模拟器依赖，再编译包含计时代码的独立宿主，最后运行诊断。

```sh
target=arm64-apple-ios15.0-simulator
(cd demos/ios && LINK_MOBILEUSE=1 swift build --triple "$target" --sdk "$sim" --scratch-path .build/lsp-ios \
  -Xcc -isysroot -Xcc "$sim" -Xswiftc -DPERFORMANCE -Xswiftc -DMOBILEUSE_PERFORMANCE \
  -Xswiftc -Xclang-linker -Xswiftc "-isysroot$sim")
LINK_MOBILEUSE=1 python3 ~/home/.agents/skills/lsp-diagnostics/lspcheck.py --ios-target "$target" \
  sdk/ios/Sources/MobileUseCore/SimulatorSession.swift sdk/ios/Sources/MobileUseUIKit/UIKitSnapshot.swift \
  demos/ios/Sources/Host/Host.swift demos/ios/Sources/Host/Performance.swift
```
