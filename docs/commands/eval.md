# 在 Android 应用内执行 Kotlin

持有[设备锁](../cli.md#2-全局参数与环境变量)并选中已连接的 Debug 应用后，可直接执行代码。先按 [Android 接入说明](../../sdk/android/README.md#kotlin-片段编译)准备编译配置。`--build` 指定的配置优先于环境变量 `MUSE_EVAL_BUILD`。

```sh
muse eval 'app.packageName'
muse eval --file query.kt
muse eval @12 '(self as android.widget.TextView).text.toString()'
muse eval @12 '(self as android.view.View).parent'
muse eval "$handle" 'self?.javaClass?.name'
muse eval --thread main 'android.os.Looper.myLooper() == android.os.Looper.getMainLooper()'
```

代码和 UTF-8 文件二选一。片段按函数体编写，开头可以逐行写 `import`。最后一个表达式或显式 `return` 的值放在 `data.value`。内联代码以减号开头时放在 `--` 后。下面的文件使用 Demo 的 Debug 构建配置，在应用进程中调用宿主方法。

```kotlin
import io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity

val ids = listOf("state/counter", "scroll/lazy", "scroll/list")
ids.filter { it.startsWith("scroll/") }.associateWith { id ->
    CaseScenarioActivity.intent(app, id).getStringExtra("scene")
}
```

## 对象与线程

`app` 是当前进程的 `Application`。`self` 的静态类型为 `Any?`，可显式转换为平台或宿主类型。

| 目标 | `self` | 默认线程 |
|---|---|---|
| 省略 | `null`，无需快照 | `worker` |
| `@ref` | 当前快照指向的实例。View 需要仍挂载，Compose 提供对应的 `LayoutInfo`，适配器子节点提供子对象，页面引用提供仍存活的 Activity 或 Fragment | `main` |
| `obj_…` | 同一 SDK 连接中先前返回的对象 | `main` |

`--thread main|worker` 显式选择线程。访问 UI 用主线程，耗时计算用工作线程。解析节点时在主线程检查代次和实例，切到工作线程后界面仍可能变化。无对应 Android 实例的虚拟节点返回 `UNSUPPORTED`。实例被回收、节点过期或句柄所属会话已结束时返回 `STALE_REF`。显式绑定失败不会运行片段。

`data.thread` 记录所选线程，有目标时 `data.target` 保留原标识。布尔、字符串、字符和常规数值直接返回，`Unit` 和空值返回 `null`。超出 JavaScript 安全整数范围的 `Long` 和非有限浮点数以字符串保留。数组和集合返回数组，字符串键映射返回对象，其他映射返回键值对数组。普通对象和循环引用返回 `handle` 与 `type`，嵌套结果也适用。

句柄只保留弱引用。刷新快照不影响仍存活的普通对象，断连即失效。修改控件后，`tree @ref` 和 `find` 仍读取旧记录。执行无引用的 `tree` 才能看到新快照，请使用新编号。控件复用后的业务身份见 [#55](https://github.com/MimicHunterZ/MobileUse/issues/55)。

## 失败与取消

| `error.data.execution` | 含义 |
|---|---|
| `not_started` | 片段尚未调用。编译失败返回 `COMPILE_ERROR`，构建不匹配返回 `BUILD_MISMATCH`，绑定失败保留目标错误码 |
| `failed` | 片段执行或结果转换抛错，返回 `EVAL_FAILED`，此前的写入可能保留 |
| `unknown` | 已发出请求且没有可靠回执，例如超时或连接中断。先独立核实状态，再决定是否重新执行 |

默认超时 10 秒，包含排队和编译。超时和解锁会取消等待，已经开始的同步 Kotlin 代码可能继续运行。命令不自动重试，也不回滚业务写入。传输沿用[现有帧大小](../../protocol/schema/common.ts)，包含 DEX 的 Base64 编码开销。
