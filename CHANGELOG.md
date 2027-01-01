# MobileUse 变更记录

## [0.2.0] - 2027-01-01

**升级前请注意** 协议版本升级至 `2`，与旧版不兼容。请先用旧版 CLI 停止守护进程，再同步升级 CLI、Agent Skill 和目标平台 Debug SDK，并重新构建 Debug 应用。

```sh
mobileuse daemon stop
npm install -g @mimichunterz/mobileuse@0.2.0
mobileuse skill install
mobileuse --version
```

- **Android Kotlin 基线与求值工具链**：协议 2 下，使用独立 KGP 的 Android 及 Flutter Android 宿主要求 Kotlin 2.0.0+；Flutter 插件改用 `mobileuse-sdk` 与 `mobileuse-flutter` 双 AAR 自动接入。首次使用 Android Kotlin 求值或升级 CLI 后，在申请设备锁前运行 `mobileuse setup android` 安装固定编译工具链（详见 [Android 指南](sdk/android/README.md#kotlin-片段编译)与 [Flutter 指南](sdk/flutter/README.md#androidapi-24)）。
- **异步求值与 Android 求值辅助**：`eval` 支持 Kotlin、Swift 和 Dart 片段直接等待异步结果，并在取消时清理会话中的挂起求值。Android 求值新增 `inspect`、`prop`、`callSuspend` 等对象探查、反射与跨线程辅助函数，同时改进编译与运行期诊断。
- **设备与应用日志**：支持按需流式查询 Android 和 iOS 历史日志及实时监听（无需接入 SDK），支持在日志就绪后显式启动 Android 应用、合并 iOS 启动日志与标准流输出，并在取消时释放采集进程。
- **统一手势轨迹与触摸执行**：新增 `gesture` 命令，在统一时间轴上描述并执行单指与多指轨迹，支持整组取消。Android 统一触摸注入并复用辅助进程；iOS 模拟器统一触摸执行并按 CoreSimulator 版本接入 DTUHID。
- **当前输入框文本编辑**：Android（View、Compose、Flutter）和 iOS 模拟器（UIKit、SwiftUI、Flutter）支持对当前聚焦输入框执行 `type`、`fill` 和编辑器动作按键（如搜索、发送）。
- **Code Mode 快照查询与等待**：支持在单次快照上执行多次本地查询，并新增异步 `waitFor` 条件等待。

## [0.1.2] - 2026-12-26

**升级前请注意** 本次改名会影响已有脚本。请先用旧版 CLI 停止守护进程，再升级并重新安装 Agent Skill。

```sh
npm install -g @mimichunterz/mobileuse@0.1.2
mobileuse skill install
mobileuse --version
```

- CLI 和 Code Mode 脚本对象统一为 `mobileuse`，守护进程改为 `mobileuse-daemon`，不保留旧名称别名。将脚本中的环境变量前缀更新为 `MOBILEUSE_`，重新申请设备锁。
- JSON 输出的 schema 更新为 `mobileuse.v1`，协议冲突记录中的守护进程版本字段改为 `mobileuseDaemonProtocol`。接入自定义解析器时请同步更新。
- Android XML 定位标记已更名。请将 SDK 和 XML Locate 插件一起升级至 `0.1.2`，重新构建 Debug 应用。

## [0.1.1] - 2026-12-25

- 原生 iOS 应用支持通过 CocoaPods 接入。在 Podfile 中指定 Git 标签 `v0.1.1` 并限定 Debug 配置，详见 [iOS 指南](sdk/ios/README.md)。
- [Android](sdk/android/README.md)、[iOS](sdk/ios/README.md) 和 [Flutter](sdk/flutter/README.md) 接入指南提供可复制给 Coding Agent 的提示词。
- Android XML 定位插件及其 Gradle Marker 纳入 SDK 发布流程。插件与 Android SDK 可一起升级到 `0.1.1`。

## [0.1.0]

MobileUse 首次公开发布。Coding Agent 可以读取运行中的应用界面、定位控件源码、执行调试代码，并通过触摸、按键和界面变化验证操作结果。

- 使用 Node.js 24+ 执行 `npm install -g @mimichunterz/mobileuse@0.1.0`，再运行 `mobileuse skill install` 安装配套操作手册。CLI 与守护进程使用协议版本 1。
- Android 支持 API 24+ 的 View 和 Compose 应用。通过 Maven Central 添加 Debug 依赖。可选 XML 定位插件 `io.github.mimichunterz.mobileuse.xml-locate` 在首版之后单独补发，插件版本同为 `0.1.0`。
- iOS 通过 SwiftPM 接入 UIKit 和 SwiftUI 应用，仅在 Debug 模拟器上启用。最低部署版本为 iOS 15，SwiftUI 采集需要 iOS 16+。
- Flutter 3.35+ 可从 [v0.1.0](https://github.com/MimicHunterZ/MobileUse/tree/v0.1.0) 的 `sdk/flutter/mobileuse_flutter` 添加 Git 开发依赖，支持 Android 和 iOS 模拟器上的混排页面。
