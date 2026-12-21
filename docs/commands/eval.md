# 在应用内执行原生及 Flutter 代码

选中已接入 MobileUse SDK 的 Debug 应用并持有[设备锁](../cli.md#2-全局参数与环境变量)后，可在 Android 上直接执行 Kotlin，在 macOS 的 iOS 模拟器上直接执行 Swift，或在已接入 `mobileuse_flutter` 的双宿主应用内执行 Flutter（Dart）。开发机自动查找 [Android 编译工具](../../sdk/android/README.md#kotlin-片段编译)、Xcode 内置 `lldb-dap` 或与目标应用匹配的本机 Flutter SDK，无需宿主工程源码、编译参数或外部调试会话。

```sh
# Android (Kotlin)
muse eval 'app.packageName'
muse eval --file query.kt
muse eval @12 '(self as android.widget.TextView).text.toString()'

# iOS 模拟器 (Swift)
muse eval 'Bundle.main.bundleIdentifier'
muse eval --file query.swift
muse eval @12 '(self as! UILabel).text'
muse eval "$handle" 'String(reflecting: type(of: self!))'
muse eval --thread main 'Thread.isMainThread'

# Flutter (Dart，Android 与 iOS 模拟器)
muse eval '1 + 2'
muse eval --file query.dart
muse eval @12 'state.setState(() { state._counter += 1; })'
muse eval --library eval_repo.dart 'EvalRepo.instance'
muse eval "$handle" 'self.bump(3)'
muse eval --runtime native 'Bundle.main.bundleIdentifier'
```

代码和 UTF-8 文件二选一。Kotlin 与 Swift 开头可逐行编写 `import`（Swift 支持 `@testable`、`@preconcurrency` 等导入属性）；Dart 禁止在片段开头编写顶层 `import` 语句（收到顶层 `import` 时返回 `INVALID_ARGS` 并提示改用 `--library`）。Kotlin 取最后一个表达式或显式 `return` 的值；Swift 与 Dart 单表达式片段直接返回该表达式的值，多语句片段通过显式 `return` 返回值，无返回值的赋值、void 调用或语句块返回 `null`。返回值放在 `data.value`。内联代码以减号开头时放在 `--` 后。

## 多运行时路由

同一 Flutter 宿主进程内并存原生运行时（Android Kotlin / iOS Swift）与 Flutter 运行时（Dart）。`mused` 按以下优先级确定执行运行时；高优先级与低优先级语义冲突时立即返回 `INVALID_ARGS`（`execution: "not_started"`）：

1. 显式 `--runtime native|flutter`；
2. 绑定目标归属：`@ref` 依据节点来源（Flutter 虚拟节点 → `flutter`，View / Compose / UIKit → `native`）；`obj_…` 依据 `mused` 在当前会话内记录的签发运行时；
3. `--file` 后缀：`.dart` → `flutter`，`.kt` → Android `native`，`.swift` → iOS `native`（跨平台后缀返回 `INVALID_ARGS`）；
4. 无绑定且无识别后缀的默认值：已宣告 Flutter 能力的已连接应用默认走 `flutter`（若当前无活跃 `FlutterEngine`，返回 `NOT_FOUND` 并提示可传 `--runtime native`，不静默回退到原生编译器）；未宣告 Flutter 能力的纯原生应用走 `native`。

在纯原生应用上显式指定 `--runtime flutter` 或传入 `.dart` 文件时返回 `UNSUPPORTED`（`execution: "not_started"`）。

## 访问业务对象

**Android** 片段直接使用 Android 平台 API 和 Kotlin 标准库编译，通过运行时类名与反射访问业务类或第三方类型，直接 `import` 业务类型会在编译阶段失败，取舍见 [ADR 0016](../adr/0016-android-eval-platform-classpath.md)。以下 `query.kt` 通过 Activity 类获取 Kotlin 伴生对象并调用业务方法：

```kotlin
import android.content.Context
import android.content.Intent

val type = app.classLoader.loadClass("io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity")
val companion = type.getField("Companion").get(null)!!
val method = companion.javaClass.getMethod("intent", Context::class.java, String::class.java)
val ids = listOf("state/counter", "scroll/lazy", "scroll/list")
ids.filter { it.startsWith("scroll/") }.associateWith { id ->
    (method.invoke(companion, app, id) as Intent).getStringExtra("scene")
}
```

已绑定目标时可直接通过 `self` 反射读取业务对象字段：

```kotlin
val tag = requireNotNull(self)
tag.javaClass.getDeclaredField("label").apply { isAccessible = true }.get(tag)
```

**iOS 模拟器**由 `mused` 托管单次 `xcrun lldb-dap` 短会话求值，取舍见 [ADR 0009](../adr/0009-mused-managed-native-debugging.md) 与 [iOS 对象探针实验](../research/ios-runtime-probe.md)。`--thread main` 在宿主模块的 Swift 栈帧内求值，无需 `import` 宿主模块即可直接读写默认 `internal` 的纯 Swift 单例、`struct` 集合及同一编译单元内的 `private` 属性：

```swift
let inbox = EvalInbox.shared
return inbox.messages.filter(\.failed).map(\.id)
```

`--thread worker` 在 SDK 的常驻工作线程栈帧内求值，默认提供 `UIKit`（含 `Foundation`）、`app` 与 `self`；访问独立业务框架或开启可测试性的模块时，可在开头显式编写 `import` 或 `@testable import`。

**Flutter（Dart）**由 `mused` 通过短连接 Dart VM Service 执行（架构与双模式机制见 [Flutter Dart 代码执行](../architecture/flutter.md#6-dart-代码执行eval) 与 [Flutter 对象探针实验](../research/flutter-runtime-probe.md)）。若目标应用已由外部 `flutter run` / `flutter attach`（含 DDS）附着，`mused` 自动跟随 HTTP `302` 重定向并复用外部 `compileExpression` 服务（支持热重载后的最新代码）；无外部调试会话时，自动读取已安装 Debug 包的 `kernel_blob.bin`、合成临时包配置并扫描 `MUSE_FLUTTER_ROOT`、`FLUTTER_ROOT`、`PATH` 与 FVM/版本管理器目录，匹配与目标 Dart 版本和 Kernel 格式一致的本机 `frontend_server` 执行零源码编译（无匹配版本返回 `UNSUPPORTED`）。

通过 `--library <uri-or-suffix>` 可指定完整库 URI 或路径后缀切换 Dart 求值作用域，直接访问未被 `main.dart` 导入的业务库及库私有成员；未命中返回 `NOT_FOUND`，多库命中返回 `AMBIGUOUS` 并列出候选 URI：

```dart
muse eval --library eval_repo.dart 'EvalRepo.instance.bump(5)'
```

## 对象与线程

Android 原生中 `app` 为当前进程的 `Application`，`self` 静态类型为 `Any?`；iOS 原生中 `app` 为 `UIApplication.shared`，`self` 静态类型为 `AnyObject?`。Flutter（Dart）中绑定对象按精确运行时类型注入，无需强转或猜测私有类名。

| 运行时与目标 | 注入变量与作用域 | 默认线程 |
|---|---|---|
| 原生 · 省略目标 | `self` 为 `null` / `nil`，无需快照 | `worker` |
| 原生 · `@ref` | `self` 为原 SDK 会话绑定的实例。Android 支持仍挂载的 `View`、Compose `LayoutInfo`、适配器子对象及存活的 `Activity` / `Fragment`；iOS 支持仍挂载的 `UIView` / `UIWindow`、适配器子对象、无障碍元素及存活的 `UIViewController` | `main` |
| 原生 · `obj_…` | `self` 为同一 SDK 连接中先前返回的引用类型实例 | `main` |
| Flutter · 省略目标 | 默认在目标 UI Isolate 的 `rootLib` 作用域执行（可用 `--library` 覆盖），无需快照 | `main` |
| Flutter · `@ref` | `self`（当前 `Element` / `BuildContext`）、`state`（`StatefulElement` 对应的 `State`，其余为 `null`）、`widget` 与 `renderObject`；默认库按 `state > widget > self` 声明库定位（可用 `--library` 覆盖） | `main` |
| Flutter · `obj_…` | `self` 为当前 SDK 会话签发的弱引用 Dart 实例；默认定位到其实例声明所在库（可用 `--library` 覆盖） | `main` |

原生运行时支持 `--thread main|worker` 显式选择线程（访问 UI 或利用 iOS 宿主主线程模块作用域时用主线程，耗时计算用工作线程；解析节点时先在主线程核对会话和实例状态，切到工作线程后界面仍可能变化）。Flutter 运行时省略 `--thread` 时固定在目标 UI Isolate 执行并返回 `thread: "main"`，显式传入 `--thread worker` 返回 `UNSUPPORTED`（`execution: "not_started"`）。

无对应原生对象实例的 SwiftUI 虚拟节点返回 `UNSUPPORTED`，不会回退到共享宿主视图。原控件或 Flutter `Element` 仍存活但暂时离开当前界面或挂载树时返回 `NOT_HITTABLE`。实例已回收、引擎重建或所属会话已结束时返回 `STALE_REF`。Add-to-App 包含多个活跃 Flutter 引擎时，无绑定请求返回 `AMBIGUOUS` 并列出候选 Isolate，绑定 `@ref` 或 `obj_…` 自动消歧到所属引擎。显式绑定失败不会运行片段。

前后台约束按宿主平台区分：Android 应用退到后台后，原生与 Flutter `eval` 均可继续执行（Compose、适配器及 Flutter 节点通过弱引用复核原实例，不在后台重新采集界面）；iOS 模拟器应用退到后台后会被 RunningBoard 内核冻结，iOS 原生与 Flutter `eval` 均要求应用处于前台，后台状态直接返回 `APP_NOT_FOREGROUND`（`execution: "not_started"`）且不启动调试会话或触碰 VM Service 端口。

`data.thread` 记录所选线程，有目标时 `data.target` 保留原标识。布尔（含 Objective-C `CFBoolean` 类型的 `NSNumber`）、字符串、字符和常规数值直接返回，`Unit`、`Void` 和空值返回 `null`。超出 JavaScript 安全整数范围（`±9007199254740991`）的整数和非有限浮点数（`NaN`、`Infinity`、`-Infinity`）以字符串保留。数组和集合返回数组。映射的键都是字符串且文本互不重复时返回对象，其余映射返回 `[key, value]` 键值对数组。引用类型实例和循环引用返回 `handle` 与 `type`，嵌套结果同样适用。iOS 中无对象身份的纯 Swift 值类型（`struct`、`enum`、非空元组、闭包）以及 Dart 中不可弱引用的值类型返回 `type` 与 `description`。

句柄只保留弱引用。刷新快照或关闭重连 Dart VM Service 短连接均不影响仍存活的对象，SDK 会话断连即失效。修改控件或调用 `state.setState(...)` 后，可用 `tree @ref` 或 `find` 查看当前界面，已落盘的历史快照文件保持不变。控件复用后的业务身份见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

## 失败与取消

| `error.data.execution` | 含义 |
|---|---|
| `not_started` | 片段尚未调用。编译失败返回 `COMPILE_ERROR`，目标绑定、参数冲突、能力/SDK 版本不匹配或前台检查失败保留对应错误码；iOS 原生目标进程已被 Xcode 等其他调试器附着时返回 `DEVICE_BUSY` |
| `failed` | 片段执行或结果转换失败，返回 `EVAL_FAILED`（含 Dart 动态派发的 `NoSuchMethodError`），此前的写入可能保留。iOS 原生中不可恢复的 Swift 运行时陷阱（如强制解包 `nil!` 触发的 `EXC_BREAKPOINT`）会在断开调试会话后终止目标进程 |
| `unknown` | 已发出求值请求且没有可靠回执，例如超时、主动解锁或连接中断。先独立核实状态，再决定是否重新执行 |

默认超时 10 秒，包含排队、编译、引擎提取或调试器附着。超时和解锁会取消等待；Android 原生已在运行的同步片段可能继续执行，iOS 原生在 `finally` 中向 `lldb-dap` 发送不终止目标进程的 `disconnect` 并恢复会话心跳，Flutter 在 `finally` 中立即关闭短连接 WebSocket（不干扰外部 `flutter attach`）并在 `pin` 未消费时调用 `runtime.flutterRelease` 清理临时钉住。命令不自动重试，也不回滚业务写入。Android 原生传输沿用[现有帧大小](../../protocol/schema/common.ts)，iOS 原生通过调试器内存直读回传结果字节，Flutter 超长结果经 Dart VM Service `getObject` 分片直读回传。
