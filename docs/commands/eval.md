# 在应用内执行原生代码

选中已接入 MobileUse SDK 的 Debug 应用并持有[设备锁](../cli.md#2-全局参数与环境变量)后，可在 Android 上直接执行 Kotlin，或在 macOS 的 iOS 模拟器上直接执行 Swift。开发机自动查找 [Android 编译工具](../../sdk/android/README.md#kotlin-片段编译)或 Xcode 内置的 `lldb-dap`，无需宿主工程源码、编译参数或安装包。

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
```

代码和 UTF-8 文件二选一，开头可逐行编写 `import`（Swift 支持 `@testable`、`@preconcurrency` 等导入属性）。Kotlin 取最后一个表达式或显式 `return` 的值；Swift 单表达式片段直接返回该表达式的值，多语句片段通过显式 `return` 返回值，无返回值的赋值或语句块返回 `null`。返回值放在 `data.value`。内联代码以减号开头时放在 `--` 后。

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

## 对象与线程

Android 中 `app` 为当前进程的 `Application`，`self` 静态类型为 `Any?`；iOS 中 `app` 为 `UIApplication.shared`，`self` 静态类型为 `AnyObject?`。

| 目标 | `self` | 默认线程 |
|---|---|---|
| 省略 | `null` / `nil`，无需快照 | `worker` |
| `@ref` | 原 SDK 会话绑定的实例。Android 支持仍挂载的 `View`、Compose `LayoutInfo`、适配器子对象及当前页面树中存活的 `Activity` 或 `Fragment`；iOS 支持仍挂载的 `UIView` / `UIWindow`、适配器子对象、无障碍元素及当前页面树中存活的 `UIViewController` 页面 | `main` |
| `obj_…` | 同一 SDK 连接中先前返回的引用类型实例 | `main` |

`--thread main|worker` 显式选择线程。访问 UI 或利用 iOS 宿主主线程模块作用域时用主线程，耗时计算用工作线程。解析节点时先在主线程核对会话和实例状态，切到工作线程后界面仍可能变化。无对应原生对象实例的虚拟节点（如 SwiftUI 与 Flutter 虚拟节点）返回 `UNSUPPORTED`，不会回退到共享宿主视图。原控件仍存活但暂时离开当前界面时返回 `NOT_HITTABLE`。实例已回收或所属会话已结束时返回 `STALE_REF`。显式绑定失败不会运行片段。

前后台约束按平台区分：Android 应用退到后台后，仍可继续查询同一会话中存活的页面或已挂载控件（Compose 和适配器节点通过弱引用复核原实例，不在后台重新采集界面）；iOS 应用退到后台后会被 RunningBoard 内核冻结，iOS `eval` 要求应用处于前台，后台状态直接返回 `APP_NOT_FOREGROUND` 且不启动调试会话。

`data.thread` 记录所选线程，有目标时 `data.target` 保留原标识。布尔（含 Objective-C `CFBoolean` 类型的 `NSNumber`）、字符串、字符和常规数值直接返回，`Unit`、`Void` 和空值返回 `null`。超出 JavaScript 安全整数范围（`±9007199254740991`）的整数和非有限浮点数（`NaN`、`Infinity`、`-Infinity`）以字符串保留。数组和集合返回数组。映射的键都是字符串且文本互不重复时返回对象，其余映射返回 `[key, value]` 键值对数组。引用类型实例和循环引用返回 `handle` 与 `type`，嵌套结果同样适用。iOS 中无对象身份的纯 Swift 值类型（`struct`、`enum`、非空元组、闭包）返回 `type` 与 `description`。

句柄只保留弱引用。刷新快照不影响仍存活的对象，断连即失效。修改控件后，可用 `tree @ref` 或 `find` 查看当前界面，已落盘的历史快照文件保持不变。控件复用后的业务身份见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

## 失败与取消

| `error.data.execution` | 含义 |
|---|---|
| `not_started` | 片段尚未调用。编译失败返回 `COMPILE_ERROR`，目标绑定或前台检查失败保留对应错误码；iOS 目标进程已被 Xcode 等其他调试器附着时返回 `DEVICE_BUSY` |
| `failed` | 片段执行或结果转换失败，返回 `EVAL_FAILED`，此前的写入可能保留。iOS 中不可恢复的 Swift 运行时陷阱（如强制解包 `nil!` 触发的 `EXC_BREAKPOINT`）会在断开调试会话后终止目标进程 |
| `unknown` | 已发出求值请求且没有可靠回执，例如超时或连接中断。先独立核实状态，再决定是否重新执行 |

默认超时 10 秒，包含排队、编译或调试器附着。超时和解锁会取消等待；Android 已在运行的同步片段可能继续执行，iOS 在 `finally` 中向 `lldb-dap` 发送不终止目标进程的 `disconnect` 并恢复会话心跳。命令不自动重试，也不回滚业务写入。Android 传输沿用[现有帧大小](../../protocol/schema/common.ts)，iOS 通过调试器内存直读回传结果字节。
