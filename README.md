<div align="center">

# MobileUse

**为 Coding Agent 打造的移动应用运行态调试工具。**

观察界面 · 定位源码 · 检查状态 · 验证结果

[![CLI on npm](https://img.shields.io/badge/npm-v0.2.0-CB3837?style=flat-square&logo=npm&logoColor=white)](https://www.npmjs.com/package/@mimichunterz/mobileuse)
![Android API 24+](https://img.shields.io/badge/Android-API%2024%2B-34A853?style=flat-square&logo=android&logoColor=white)
![iOS simulator](https://img.shields.io/badge/iOS-Simulator-27272A?style=flat-square&logo=apple&logoColor=white)
![Flutter 3.35+](https://img.shields.io/badge/Flutter-3.35%2B-027DFD?style=flat-square&logo=flutter&logoColor=white)
[![Apache 2.0](https://img.shields.io/badge/License-Apache%202.0-64748B?style=flat-square)](LICENSE)

[English](README.en.md) · **简体中文**

https://github.com/user-attachments/assets/e65c52c9-e88f-4eb1-b71c-e4e397e42df1

*模拟选座场景的动画演示，Token 数量仅作示意。*

</div>

MobileUse 让 Coding Agent 可以直接访问自己开发的移动应用的运行态。Debug SDK 提供真实组件树与运行时对象，`mobileuse` CLI 和配套 Agent Skill 为 Android、iOS 和 Flutter 提供统一的使用方式。

Agent 不必仅凭截图猜测控件来自哪里，也不必为了每次检查反复修改日志、重新编译应用。它可以直接读取正在运行的界面，追踪创建位置，执行原生语言代码，操作控件并观察结果。

## ✨ 核心能力

| | 能力 | Agent 可以做什么 |
| :---: | --- | --- |
| 🔍 | **UI Inspection · UI 检查** | 读取真实组件层级，按文本、类名或标识查找控件，检查可见性、动作和几何信息。 |
| 📍 | **Source Location · 源码定位** | 从界面节点追踪到创建调用、资源声明或创建栈。 |
| ⚡ | **Runtime Evaluation · 运行态求值** | 在运行中的 Debug 应用内执行 Kotlin、Swift 或 Dart，查询对象、读取或修改业务状态。 |
| 🎯 | **UI Interaction · UI 操作** | 按引用或坐标操作控件，发送按键，编辑输入框，并观察界面变化。 |
| 📋 | **[Device Logs · 设备日志](.agents/skills/mobileuse/references/logs.md)** | 无需 SDK，查询系统保留的日志、监听新增记录，或在启动应用时采集输出。 |
| ⌘ | **Code Mode · 代码模式** | 用 TypeScript 编排多个命令，在本地搜索冻结快照，仅返回所需数据。 |

SDK 支持 Android View 与 Compose、UIKit 与 SwiftUI，以及 Flutter 和原生框架的混排组件树。

## 🚀 快速开始

### 安装

需要 Node.js 24 或更高版本。

```bash
npm install -g @mimichunterz/mobileuse@0.2.0
mobileuse skill install
mobileuse --version
```

npm 包内包含 CLI、守护进程及同版本的 Agent Skill。守护进程按需启动，无需另行配置 MCP Server。

### 接入应用

在目标应用的工作区中，将下面整段复制给你的 Coding Agent：

```text
在当前项目中接入 MobileUse。

确认 Node.js 24+ 可用，然后安装 CLI 和配套 Skill：
  npm install -g @mimichunterz/mobileuse@0.2.0
  mobileuse skill install
  mobileuse --version

识别现有框架和构建配置，阅读匹配的接入指南：
Android: https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/android/README.md
iOS: https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/ios/README.md
Flutter: https://github.com/MimicHunterZ/MobileUse/blob/main/sdk/flutter/README.md

沿用项目约定并保留现有改动，仅在 Debug 构建接入同版本 SDK。使用已有测试设备或模拟器，实际构建运行应用，
验证 MobileUse 能读取真实界面，并确认生产构建不包含调试实现。
释放本次设备锁，报告实际验收结果及未验证项。
```

## 🖥️ 使用 MobileUse

### 检查运行中的界面

Android 上执行 Kotlin 代码所需的编译环境见 [Kotlin 求值](sdk/android/README.md#kotlin-片段编译)。

选择设备和已连接的目标应用，再申请设备锁。

```bash
mobileuse devices
mobileuse apps -d '<设备-id>'

export MOBILEUSE_DEVICE='<设备-id>'
export MOBILEUSE_APP='<应用-target>'

# 根据上方命令的返回结果替换占位值
MOBILEUSE_LOCK=$(mobileuse lock | jq -er '.data.lockId') && export MOBILEUSE_LOCK
# 确认申请成功后再继续

mobileuse tree
mobileuse find '登录'
```

下面的示例复用当前 Shell 中的设备、应用和锁。结束后执行 `mobileuse unlock`。上述锁获取命令需要 `jq`。

紧凑树便于 Agent 阅读，完整 JSON 快照保存为文件，可进一步检查被折叠、隐藏和位于视口外的已采集节点。

### 从控件追踪到源码

```bash
mobileuse find '登录'
mobileuse locate @12
```

本例及后续示例中的引用，请替换为实际查询返回并确认过的控件引用。

定位来源覆盖 Compose 调用位置、Android XML 布局、UIKit 创建栈、SwiftUI 创建标记、Storyboard/XIB 声明和 Flutter Widget 创建位置。定位精度取决于框架的调试信息和已启用的源码标记配置。

### 在运行中的应用内执行代码

```bash
# Android
mobileuse eval --runtime native 'app.packageName'

# iOS 模拟器
mobileuse eval --runtime native 'Bundle.main.bundleIdentifier'

# Flutter
mobileuse eval --runtime flutter '1 + 2'
```

绑定控件引用或对象句柄，可以直接检查具体运行时实例。复杂代码片段可使用 `--file` 传入。目标语言由运行时参数或应用所提供的能力决定。

求值片段可以[等待异步结果](.agents/skills/mobileuse/references/eval.md#等待异步结果)。在 Android 上，Agent 还能通过 [`inspect`、`prop` 和 `callSuspend`](.agents/skills/mobileuse/references/eval.md#android-原生) 查看对象结构、读取嵌套属性和调用 Kotlin 挂起函数。

### 操作界面并观察变化

```bash
mobileuse tree
mobileuse tap @12
mobileuse doubletap @12
mobileuse longpress @12
mobileuse swipe up
mobileuse drag @12 @25
mobileuse key ENTER
```

各命令是独立的操作示例，执行前根据当前界面选择正确目标。

对于地图缩放、图片旋转等多指操作，[`gesture`](.agents/skills/mobileuse/references/gesture.md) 可以在同一时间轴上描述每根手指的移动轨迹。

Agent 可以在当前输入框中插入、替换或清空文字，也可以触发应用定义的搜索、发送等动作。

```bash
mobileuse tap @12
mobileuse fill "移动"
mobileuse type "应用"
mobileuse key action
```

iOS Demo 点击上层按钮后的实际回执：

```text
tap @822 sent
snapshotId: snap_15
diff:
  ~ Text @924 "上层按钮"
  ~ AccessibilityNode @930 label="上层按钮" value="开始、上层按钮"
```

输入发送成功和业务结果是两回事。Agent 可以读取界面差异或再次查询运行状态，确认预期的变化，而不是在结果不明确时盲目重发。

### Code Mode

TypeScript 在开发机上执行。一次采集快照、本地完成搜索，只向 Agent 返回所需结果。

```bash
mobileuse run <<'TS'
const snapshot = await mobileuse.tree()
const buttons = snapshot.find({ text: "登录", exact: true })
const [button] = buttons

if (buttons.length !== 1 || !button) {
  return { matches: buttons.length }
}

return await mobileuse.locate(button.ref)
TS
```

Code Mode 支持本地模块、已安装的 npm 包、控制流、异步操作和结构化返回值。通过一个脚本组合 UI 查询、交互和应用内代码执行。

例如，多个商品都有「加入购物车」按钮时，脚本可以在同一份快照中[按商品名找到对应行和按钮](.agents/skills/mobileuse/references/run.md#一次采集多次本地查询)，点击后通过 [`waitFor`](.agents/skills/mobileuse/references/run.md#等待条件waitfor) 等待购物车数量更新。

完成操作后，释放本次任务申请的锁：

```bash
mobileuse unlock
unset MOBILEUSE_LOCK
```

## 📱 平台支持

| 框架 | 支持范围 | 接入方式 | 源码定位 |
| --- | --- | --- | --- |
| **Android View** | Android 7.0 / API 24+ | Maven Debug 依赖 | XML / 资源证据 |
| **Jetpack Compose** | Android API 24+ | Debug Compose 扩展 | Composable 调用位置 |
| **UIKit** | iOS 15+ 模拟器 | SwiftPM 或 Git CocoaPods | 创建栈、Storyboard/XIB |
| **SwiftUI** | iOS 16+ 模拟器 | SwiftPM 或 Git CocoaPods | Debug 源码标记 |
| **Flutter** | Flutter 3.35+、Dart 3.9+、Android API 24+ / iOS 16+ 模拟器 | 固定到已发布标签的 Git 开发依赖 | Widget 创建位置 |

Android 和 Flutter Android 的 Kotlin 工程要求 Kotlin 2.0.0+。纯 Java 宿主无需引入 Kotlin 插件。

Android 通过 ADB 支持真机和模拟器。iOS 调试与输入范围限于模拟器，需要兼容的 macOS 和 Xcode 环境；原生求值依赖 LLDB-DAP，已有调试器附加时应先解除。

**仅用于 Debug。** 按文档接入后，生产构建不包含调试实现及其初始化副作用。

源码定位以实际证据为准，并非所有节点都能获得精确位置。框架调试信息与选配源码标记决定可达到的精度。Flutter 暂未通过 pub.dev 分发。MobileUse 仍处于 0.x 早期版本，请保持 CLI、SDK 和 Skill 的版本一致。

## License

[Apache License 2.0](LICENSE)。
