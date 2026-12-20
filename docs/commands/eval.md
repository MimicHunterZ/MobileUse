# 在 Android 应用内执行 Kotlin

选中已接入 MobileUse SDK 的 Android Debug 应用并持有[设备锁](../cli.md#2-全局参数与环境变量)后，可直接执行 Kotlin。开发机自动查找[编译工具](../../sdk/android/README.md#kotlin-片段编译)，无需宿主工程或 APK。

```sh
muse eval 'app.packageName'
muse eval --file query.kt
muse eval @12 '(self as android.widget.TextView).text.toString()'
muse eval @12 '(self as android.view.View).parent'
muse eval "$handle" 'self?.javaClass?.name'
muse eval --thread main 'android.os.Looper.myLooper() == android.os.Looper.getMainLooper()'
```

代码和 UTF-8 文件二选一。片段按函数体编写，开头可以逐行写 `import`。最后一个表达式或显式 `return` 的值放在 `data.value`。内联代码以减号开头时放在 `--` 后。

## 访问业务对象

片段可以直接使用 Android 平台 API 和 Kotlin 标准库。访问业务类或第三方类型时，使用运行时类名和反射。直接 `import` 这些类型会在编译阶段失败。取舍见 [ADR 0016](../adr/0016-android-eval-platform-classpath.md)。

以下 `query.kt` 使用 Demo 的 Activity 类获取 Kotlin 伴生对象，调用业务方法并筛选结果。运行 `muse eval --file query.kt` 即可，无需先采集树。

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

如果已绑定对象，可以直接通过 `self` 查询。以下片段读取 Demo 的 `tag_vip` 节点所对应的业务对象字段。

```kotlin
val tag = requireNotNull(self)
tag.javaClass.getDeclaredField("label").apply { isAccessible = true }.get(tag)
```

## 对象与线程

`app` 是当前进程的 `Application`。`self` 的静态类型为 `Any?`，可显式转换为平台类型。

| 目标 | `self` | 默认线程 |
|---|---|---|
| 省略 | `null`，无需快照 | `worker` |
| `@ref` | 原 SDK 会话绑定的实例。View 需要仍挂载，Compose 提供对应的 `LayoutInfo`，适配器子节点提供子对象，页面引用提供仍存活的 Activity 或 Fragment | `main` |
| `obj_…` | 同一 SDK 连接中先前返回的对象 | `main` |

`--thread main|worker` 显式选择线程。访问 UI 用主线程，耗时计算用工作线程。解析节点时在主线程检查会话和实例，切到工作线程后界面仍可能变化。应用退到后台后，可以继续查询同一会话中存活的页面或仍挂载的控件。Compose 和适配器节点通过弱引用复核原实例，不在后台采集界面。无对应 Android 实例的虚拟节点返回 `UNSUPPORTED`。原控件仍存活但暂时离开界面时返回 `NOT_HITTABLE`。实例已回收或所属会话已结束时返回 `STALE_REF`。显式绑定失败不会运行片段。

`data.thread` 记录所选线程，有目标时 `data.target` 保留原标识。布尔、字符串、字符和常规数值直接返回，`Unit` 和空值返回 `null`。超出 JavaScript 安全整数范围的 `Long` 和非有限浮点数以字符串保留。数组和集合返回数组。映射的键都是字符串且文本互不重复时返回对象，其余映射返回键值对数组。普通对象和循环引用返回 `handle` 与 `type`，嵌套结果也适用。

句柄只保留弱引用。刷新快照不影响仍存活的普通对象，断连即失效。修改控件后，可用 `tree @ref` 或 `find` 查看当前界面。控件复用后的业务身份见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

## 失败与取消

| `error.data.execution` | 含义 |
|---|---|
| `not_started` | 片段尚未调用。编译失败返回 `COMPILE_ERROR`，绑定失败保留目标错误码 |
| `failed` | 片段执行或结果转换抛错，返回 `EVAL_FAILED`，此前的写入可能保留 |
| `unknown` | 已发出请求且没有可靠回执，例如超时或连接中断。先独立核实状态，再决定是否重新执行 |

默认超时 10 秒，包含排队和编译。超时和解锁会取消等待，已经开始的同步 Kotlin 代码可能继续运行。命令不自动重试，也不回滚业务写入。传输沿用[现有帧大小](../../protocol/schema/common.ts)，包含 DEX 的 Base64 编码开销。
