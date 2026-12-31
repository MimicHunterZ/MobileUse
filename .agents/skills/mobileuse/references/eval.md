# eval

在已连接的应用中执行 Kotlin、Swift 或 Dart，检查或修改运行中的对象。

## 用法

```text
mobileuse eval [@ref|obj_…] <code|--file path> [--runtime native|flutter] [--library <uri-or-suffix>] [--thread main|worker]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `@ref\|obj_…` | 使用 tree 或 find 返回的节点引用，例如 @12，或同一会话内求值返回的对象句柄 | 可省略 |
| `code` | 作为一个参数传入的内联代码 | 二选一 |
| `--file path` | 从文件读取代码（开发机上的 UTF-8 文件路径） | 二选一 |
| `--runtime native\|flutter` | 指定运行时（native 执行 Kotlin 或 Swift，flutter 执行 Dart） | — |
| `--library <uri-or-suffix>` | 仅限 Dart，切换求值作用域（完整库 URI 或唯一匹配的路径后缀） | — |
| `--thread main\|worker` | 指定执行线程（原生访问 UI 选 main，耗时计算选 worker） | — |

## 使用条件与约束

Android 原生求值需先在相同的 MOBILEUSE_HOME 下执行 mobileuse setup android。

持有设备锁，选定唯一的已连接 Debug 应用。Android 允许后台求值。iOS 模拟器需在 macOS 上运行，原生与 Flutter 求值都要求应用在前台。

内联代码和 `--file` 必须二选一，代码不能为空或全为空白。代码以减号开头时，先写完选项，再加 `--` 结束选项解析。

指定的运行时、目标归属、文件后缀与宿主平台须一致。Flutter 仅支持 main。原生绑定目标时默认 main，省略目标时默认 worker。

片段可直接调用 Kotlin 挂起函数或使用 Swift、Dart 的 `await`。Dart 返回 Future 时等待其完成。独立启动的任务需在片段内显式等待。

读取文件、排队、编译、调试器附着和等待片段完成共用 `--timeout`。超时后业务操作仍可能继续。

## 输出

成功时返回 JSON。

| 字段 | 类型 | 出现条件 | 含义 |
| --- | --- | --- | --- |
| `data.target` | `string` | 可选 | 绑定目标时返回原节点引用或对象句柄 |
| `data.thread` | `main \| worker` | 必有 | 片段的执行上下文，Flutter 的 main 指目标 UI Isolate，原生 worker 在挂起后可能更换线程 |
| `data.value` | `string \| number \| boolean \| null \| array \| object` | 必有 | 片段完成后的返回值，空值或无返回值时为 null |
| `error.data.execution` | `not_started \| failed \| unknown` | 失败时 | 片段执行状态 |

## 选择运行时

按[选择设备与应用](../SKILL.md#选择设备与应用)和[设备锁](../SKILL.md#设备锁)确认进程并持锁。先用只读表达式确认运行时和业务对象。无目标时可直接求值，无需采集界面。

`mobileuse-daemon` 依次根据以下信息选择运行时。出现冲突时返回 `INVALID_ARGS`，片段未执行。

1. 显式指定的 `--runtime`。在 Flutter 宿主内检查原生状态时指定 `--runtime native`。
2. 目标归属。Flutter 虚拟节点使用 Dart，原生节点使用宿主语言。对象句柄沿用签发时的运行时。
3. 文件后缀。`.kt` 适用于 Android，`.swift` 适用于 iOS 模拟器，`.dart` 适用于 Flutter。
4. 应用能力。接入 Flutter 求值的应用默认执行 Dart，其余应用默认执行原生代码。纯原生应用请求 Flutter 会返回 `UNSUPPORTED`。

## 等待异步结果

直接在片段里等待需要的操作，命令只返回一次结果。后续读取依赖写入时，先等待写入完成。启动回调或独立任务后立即返回，命令可能在业务操作完成前结束。

等待期间应用可以继续处理界面事件，同一设备的后续命令仍在排队。避免在片段里等待需要下一条 `mobileuse tap` 才能完成的操作。访问界面前重新检查目标是否仍挂载、是否仍代表原业务对象。

## 对象与线程

将示例中的 `@12` 换成 `mobileuse tree` 或 `mobileuse find` 返回并核对过的引用。列表滚动或刷新后，先核对当前业务内容。需要检查先前返回的同一实例时，将回执中该对象的 `handle` 原样保存到变量 `handle`，后续用 `"$handle"` 作为目标。

重新采集界面后仍可使用存活对象的句柄。对象回收、引擎重建或 SDK 会话结束后需重新获取句柄。绑定失败时片段未执行，按[控件与引用](errors.md#控件与引用)核对目标。

### Android 原生

按 [setup android](setup-android.md) 准备工具链。编译只使用 Kotlin 2.0 语言与 API、stdlib 2.0.0 和本机最高可用数字版本的 Android 平台。调用新平台 API 前核对设备版本，例如先读取 `android.os.Build.VERSION.SDK_INT`。Kotlin 片段可在开头逐行 `import` 平台类型，返回最后一个表达式或显式 `return` 的值。

`app` 是进程的 `Application`。`self` 的类型为 `Any?`，省略目标时为 `null`。可绑定仍挂载的 View、Compose LayoutInfo、适配器子对象和存活的 Activity 或 Fragment。访问界面用主线程，切换到工作线程后界面可能变化。

```sh
mobileuse eval --runtime native 'app.packageName'
mobileuse eval --runtime native -- '-1 - 2'
mobileuse eval @12 '(self as android.widget.TextView).text.toString()'
```

高版本标准库 API 编译失败时改用基线支持的写法。设备缺少平台 API 时可能已执行部分代码，先检查副作用再选替代实现。访问业务类或 AndroidX 类型需通过反射，片段内置了以下函数风格辅助方法（位于 `EvalScope` 接收者上，与用户 `import` 别名隔离）：

| 函数                                                                       | 用途与关键行为                                                                                                                                                                       |
| -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `clazz(name)`                                                              | 通过 `app.classLoader` 加载应用或 AndroidX 类                                                                                                                                        |
| `prop(target, path)`                                                       | 按 `.` 分段读取属性（如 `"viewModel.uiState.value.items"`），优先零参 getter（含 `isXxx` 与 Kotlin `internal` 成员），再回退父类/私有字段；中间段为 `null` 时报错指明前缀            |
| `setProp(target, path, value)`                                             | 按 `.` 定位宿主对象后写入末段属性，优先匹配单参 setter，无同名 setter 时回退字段写入；存在同名 setter 但参数类型不匹配时报错列出候选签名，不静默绕过                                 |
| `call(target, name, *args)`<br>`call(target, method, *args)`               | 调用实例方法（含父类、接口与非公开成员），自动处理基本类型装箱并解包 `InvocationTargetException`；可在普通局部函数内调用。参数不匹配或重载歧义时列出候选签名，可用显式 `Method` 消歧 |
| `callStatic(className \| type, name, *args)`                               | 仅匹配并调用静态方法                                                                                                                                                                 |
| `callSuspend(target, name, *args)`<br>`callSuspend(target, method, *args)` | 挂起调用 Kotlin `suspend` 方法（自动匹配末尾 `Continuation` 参数，调用时只传业务参数）；静态/顶层方法 `target` 传 `null`                                                             |
| `inspect(target, depth = 1)`                                               | 返回类名与非静态声明字段摘要（停在 `Object` 与常见大型 Android 框架基类前），**不调用**任意业务对象的 `toString()`                                                                   |
| `methods(target, filter = "")`                                             | 列出对象或类上的去重方法签名，按关键字过滤，便于核对重载参数                                                                                                                         |
| `onMain { ... }` / `onWorker { ... }`                                      | 挂起切换至主线程或短生命周期后台线程执行同步块并原样回传结果或异常；已在目标线程时直接执行                                                                                           |

以下 `query.kt` 以示例应用的 `CaseScenarioActivity` 为例，按实际应用替换类名、方法和参数。

```kotlin
import android.content.Intent

val companion = clazz("io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity").getField("Companion").get(null)!!
val ids = listOf("state/counter", "scroll/lazy", "scroll/list")
ids.filter { it.startsWith("scroll/") }.associateWith { id ->
    (call(companion, "intent", app, id) as Intent).getStringExtra("scene")
}
```

执行 `mobileuse eval --file query.kt`，核对 `data.value` 中的两个滚动场景。若已有带 `label` 字段的业务对象句柄，可直接用 `prop` 读取或用 `inspect` 探查字段：

```sh
mobileuse eval "$handle" 'prop(requireNotNull(self), "label")'
mobileuse eval "$handle" 'inspect(self)'
```

片段支持 `suspend` 调用。例如在 Android Demo 的 `structure/native` 场景中，用 `mobileuse tree --full --format json` 取得 `CaseScenarioActivity` 的页面引用，先用 `callSuspend` 读取用户名，再按方法名传参改名，最后用 `mobileuse find --id input_user` 核对界面。

```sh
mobileuse eval @12 'callSuspend(requireNotNull(self), "userName")'
mobileuse eval @12 'callSuspend(requireNotNull(self), "renameUser", "bob", 200L)'
```

当同名重载存在歧义（例如传入 `null` 或同实现多接口）时，先用 `methods(target, "methodName")` 核对签名，再取具体 `java.lang.reflect.Method`（挂起方法参数末尾加 `Continuation::class.java`）传给 `call` 或 `callSuspend` 消歧。

单次片段内需要同时访问主线程 UI 与阻塞式后台接口（如 Room 数据库）时，可用 `onMain` 与 `onWorker` 切换线程，无需拆成两次 `eval`。单次回调仍可用标准库的 `suspendCoroutine` 等待。直接返回 Java `Future` 或 Kotlin `Deferred` 会得到对象句柄。避免在主线程调用阻塞式 `get()`。

### iOS 模拟器原生

开发机需有 Xcode 的 `lldb-dap`。若已有调试器附着，返回 `DEVICE_BUSY`，待该会话结束再求值。`app` 是 `UIApplication.shared`。`self` 的类型为 `AnyObject?`，省略目标时为 `nil`。可绑定仍挂载的 UIView、UIWindow、适配器子对象、无障碍元素和存活的 UIViewController。没有原生实例的 SwiftUI 虚拟节点返回 `UNSUPPORTED`，改选有实例的目标。

```sh
mobileuse eval --runtime native 'Bundle.main.bundleIdentifier'
mobileuse eval --runtime native --thread main 'Thread.isMainThread'
mobileuse eval @12 '(self as? UILabel)?.text'
```

工作线程在 SDK 栈帧内求值，可用 UIKit 和 Foundation。主线程在宿主模块的 Swift 栈帧内求值，可直接访问 `internal` 声明与同一编译单元内的 `private` 属性。独立框架可在开头逐行 `import`，支持 `@testable` 和 `@preconcurrency`。单表达式直接返回，多语句片段用 `return` 返回值。

例如应用包含 `EvalInbox.shared` 单例时，把以下查询保存为 `query.swift`。

```swift
let inbox = EvalInbox.shared
return inbox.messages.filter(\.failed).map(\.id)
```

```sh
mobileuse eval --thread main --file query.swift
mobileuse eval --runtime native --thread main 'EvalInbox.shared'
```

第一条返回失败消息的 ID 列表。将第二条返回的 `data.value.handle` 保存为 `handle`，执行 `mobileuse eval "$handle" 'String(reflecting: type(of: self!))'` 核对对象类型。

异步方法直接写 `await`，可能抛错时写 `try await`。例如用以下片段等待后再读取标签。访问 UI 选 `main`，异步片段在主执行器上运行。自行创建的 `Task` 需显式等待其 `value`。

```sh
mobileuse eval @12 --thread main 'try await Task.sleep(nanoseconds: 50_000_000)
return (self as? UILabel)?.text'
```

### Flutter

宿主需接入 `mobileuse_flutter`。有外部 `flutter run` 或 `flutter attach` 时复用编译服务。独立执行时需本机存在匹配的 Flutter SDK，版本不匹配返回 `UNSUPPORTED`，检查 `MOBILEUSE_FLUTTER_ROOT`、`FLUTTER_ROOT`、`PATH` 或 FVM 安装。无活跃引擎时返回 `NOT_FOUND`，等待引擎就绪。只需检查宿主时可显式选择 `--runtime native`。多个引擎返回 `AMBIGUOUS` 时，绑定目标引擎的节点或句柄。`--thread worker` 返回 `UNSUPPORTED`。

| 目标    | 注入变量与默认作用域                                                                                                                                                        |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 无      | 使用目标 UI Isolate 的根库 `rootLib`                                                                                                                                        |
| `@ref`  | `self` 是当前 Element（BuildContext），同时注入 `state`、`widget` 和 `renderObject`。仅 StatefulElement 有非空 `state`。依次按 `state`、`widget`、`self` 的声明库确定作用域 |
| `obj_…` | `self` 是原 Dart 实例，使用实例声明库                                                                                                                                       |

变量按实际运行时类型注入。Dart 片段开头写顶层 `import` 会返回 `INVALID_ARGS`。用 `--library` 切换到目标库，可访问根库未导入的业务类与库私有成员。`NOT_FOUND` 时核对库路径，`AMBIGUOUS` 时从候选中选完整 URI。

```sh
mobileuse eval --runtime flutter '1 + 2'
mobileuse eval --file query.dart
mobileuse eval --library eval_repo.dart 'EvalRepo.instance'
```

`query.dart` 可写单个表达式 `1 + 2`，多语句时显式 `return`。第三条适用于存在 `eval_repo.dart` 和 `EvalRepo.instance` 的应用。将其返回的 `data.value.handle` 保存为 `handle`。下例先读取计数，确认本次任务需要修改后再增加 5，并读回同一实例的字段核对增量。

```sh
mobileuse eval "$handle" 'self._secretCount'
mobileuse eval "$handle" 'self.bump(5)'
mobileuse eval "$handle" 'self._secretCount'
```

直接返回 `Future` 时，`data.value` 是完成值。下面的第一条命令得到 `42`。第二条绑定 StatefulElement，等待一帧后检查组件是否仍挂载。集合里的 `Future` 需要在片段内自行等待，例如用 `Future.wait`。

```sh
mobileuse eval --runtime flutter 'Future.value(42)'
mobileuse eval @12 'await WidgetsBinding.instance.endOfFrame; return state.mounted;'
```

若要验证界面更新，选择对应的 StatefulElement，先读 `mobileuse eval @12 'state._counter'`。执行一次 `mobileuse eval @12 'state.setState(() { state._counter += 1; })'` 后，用 `mobileuse tree @12` 或 `mobileuse find` 核对新计数。历史快照文件保留原值。

## 读取返回值

布尔、字符、字符串和常规数值直接返回，含 Objective-C 的 CFBoolean。超出 ±9007199254740991 的整数和非有限浮点数以字符串保留。数组与集合返回数组。映射的键为互不重复的字符串时返回对象，否则返回 `[key, value]` 键值对数组。

引用实例和循环引用返回 `handle` 与 `type`，嵌套结果同样适用。无对象身份的 Swift 值类型（如结构体、枚举、非空元组、闭包）和无法弱引用的 Dart 值返回 `type` 与 `description`，无法作为后续句柄。

## 失败与取消

| `error.data.execution` | 含义与处理                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `not_started`          | 片段尚未调用。根据[错误码](errors.md)检查参数、目标或编译错误。                                                                  |
| `failed`               | 片段执行或结果转换失败，返回 `EVAL_FAILED`，包括 Dart 动态调用触发的 `NoSuchMethodError`。异常前的写入可能保留，先核对业务状态。 |
| `unknown`              | 求值请求发出后超时、解锁或断连，缺少可靠回执。通过只读查询、界面或应用记录确认是否已写入，结果仍未知时停止重试。                 |

超时或主动解锁会停止等待。原生任务按语言的协作式取消机制响应。Dart 的 `Future` 和已发出的业务请求仍可能在命令结束后写入。命令不会回滚写入或自动重试。片段自己抛出的超时异常按执行失败处理。遇到 Swift 不可恢复的运行时陷阱（如强制解包 `nil`）时，调试器断开后目标进程可能终止，需重新连接并核对业务状态。

<!-- Generated by MobileUse: 5edafcd84d68d74283a03b208a7c68d72a9936a86dbeb31f8c63585519db0318 -->
