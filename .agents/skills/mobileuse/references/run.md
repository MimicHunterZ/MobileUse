# run

在开发机执行 TypeScript 脚本，返回脚本选取的 JSON 数据。

## 用法

```text
mobileuse run [code] [--file path]
```

## 参数

| 参数 | 含义 | 默认值 |
| --- | --- | --- |
| `code` | 内联代码，未指定代码和文件时从标准输入读取 | 可省略 |
| `--file path` | 从文件读取代码（开发机上的 UTF-8 文件路径） | — |

## 使用条件与约束

需要 Node.js 24 或更高版本。每次调用在独立子进程中以调用方权限运行。

内联代码和 `--file` 互斥。

支持可擦除的 TypeScript 类型、顶层 await 和 return。运行前不做类型检查。

--timeout 用于单条命令，脚本总时长由调用方控制。

## 输出

成功时 `data` 为脚本通过 `return` 选取的任意 JSON 值。未返回值时为 `null`。

## 示例

短脚本可直接传入参数。多行脚本可用带引号的 heredoc，避免 Shell 展开脚本中的变量。

```sh
mobileuse run 'return await Promise.resolve({ count: 3 })'

mobileuse run <<'TS'
const values: number[] = await Promise.resolve([2, 4, 6])
console.log("样本数", values.length)
return values.filter(value => value > 2)
TS
```

第二个示例的 `data` 为 `[4,6]`。脚本日志和直接写入的标准输出都进入 stderr，stdout 只含一个 JSON 信封。

用 [mobileuse.logs](logs.md#在-code-mode-中处理) 逐条处理设备日志，按需返回筛选结果。

## 脚本文件与导入

把下面的代码保存为 `task.ts`，运行 `mobileuse run --file task.ts`，返回的 `data` 为 `"task.ts"`。

```ts
import { basename } from "node:path"

const path: string = import.meta.filename
return basename(path)
```

三种入口都支持静态导入 Node.js 内置模块、本地 TypeScript 模块和已安装的 npm 包。相对路径和 npm 包按 Node.js 的模块规则解析。内联代码和标准输入以当前工作目录为起点，文件脚本以脚本所在目录为起点。例如，`mobileuse run --file scripts/task.ts` 中的 `import { next } from "./helper.ts"` 加载 `scripts/helper.ts`。每次运行都会重新加载模块，无需安装 TypeScript 或创建 `tsconfig.json`。

## 失败处理

语法错误、未捕获异常、未处理的 Promise 拒绝和子进程异常退出都会返回失败信封与非零退出码。按 `error.message` 和 `error.data.source` 确认来源。Node.js 提供错误位置时，查看 `error.data.line`、`error.data.column` 和 `error.data.stack`。子进程提前退出时检查 `error.data.exitCode` 和 `error.data.signal`。

脚本不会自动补写 `await`。有依赖的操作逐条等待，独立任务可用 `await Promise.all(...)`。脚本正常返回前等待已发起的 MobileUse 命令完成。普通定时器和监听器不会延长运行时间。

选项请传普通对象。异步获取目标时先等待结果，例如 `await mobileuse.input.key("ENTER", await getTarget())`。直接传 Promise、thenable、Map 或 Proxy 会在发送前报 `INVALID_ARGS`。接受选项的远端命令都可单独指定超时，例如 `await mobileuse.find({ text: "登录", timeout: "30s" })`。

命令失败会抛出带有[错误码](errors.md) `code`、`message` 和可选 `data` 的异常。脚本可捕获异常并继续。脚本主体运行时抛出的 `SyntaxError`（如解析无效 JSON）记为 `INTERNAL`。`mobileuse.eval()` 保留远端错误码，收到 `COMPILE_ERROR` 时也要检查此前输入的回执。

运行失败时，`error.data.commands` 按调用顺序列出命令名和已知状态。检查 `succeeded` 的锁回执、`failed` 的错误码与数据。子进程退出时仍为 `pending` 的命令可能已经执行，先用 `mobileuse locks` 核对锁状态。

## 点击

`await mobileuse.input.tap(button.ref)` 会在发送前复核原控件和可点击位置。按全屏物理像素点击时传 `{ x: 120, y: 360 }` 或 `"120,360"`。第二个参数可指定 `device`、`app`、`lock` 和 `timeout`。脚本直接取得完整 JSON 回执。

批量点击用 `for...of` 逐条等待。下面的示例复用 `MOBILEUSE_LOCK` 和 `MOBILEUSE_APP`，假设已把两个可依次点击的控件引用分别设为环境变量 `FIRST_REF` 和 `SECOND_REF`。

```sh
mobileuse run <<'TS'
const { FIRST_REF, SECOND_REF } = process.env
if (!FIRST_REF || !SECOND_REF) throw new Error("缺少节点引用")
const results = []
for (const ref of [FIRST_REF, SECOND_REF]) {
  const { delivery, ui } = await mobileuse.input.tap(ref)
  results.push({ ref, delivery, ui: ui?.kind })
  if (ui?.kind === "unavailable") break
}
return results
TS
```

漏写 `await` 或使用 `forEach(async ...)` 时，前一步失败前，后续命令可能已经入队。结束时等待无法恢复依赖顺序。输入不会自动回滚或重放。

`delivery=sent` 且 `ui.kind=unavailable` 表示输入已发送、观察失败。先查询应用状态，避免重复点击。成功取得全局界面时，即使脚本只返回发送状态，也会更新同一会话的差异基线。脚本失败后，按 `error.data.commands` 中的 `data.delivery` 和 `data.release` [判断输入结果](../SKILL.md#判断输入结果)。写出后尚未收到确定回执的输入记为 `pending` 和 `delivery=unknown`。

## 文本输入

选定接入支持编辑输入的 Debug SDK（Android 或 iOS 模拟器）的前台应用并持锁。假设当前搜索框引用为 `@12`，应用接受原样输入，替换后光标位于末尾。下面的脚本输入「移动应用」后触发搜索。

```sh
mobileuse run <<'TS'
await mobileuse.input.tap("@12")
await mobileuse.input.fill("移动")
await mobileuse.input.type("应用")
return await mobileuse.input.key("action")
TS
```

[fill](fill.md) 和 [type](type.md) 直接传原始字符串，例如 `await mobileuse.input.fill("")` 清空，`await mobileuse.input.type("--help")` 输入字面文本。第二个参数可指定 `device`、`app`、`lock` 和 `timeout`。每次调用都重新获取当前编辑焦点。应用可能过滤文字或自动换框，提交前按需复查内容与焦点。[key action](key.md#触发编辑器动作) 可能直接提交，结果未知时先核对业务状态。

## 手势与按键

以下每行独立执行。先设置 `MOBILEUSE_LOCK` 和 `MOBILEUSE_APP`，把引用和坐标换成当前页面的目标。可在选项对象中指定 `device`、`app`、`lock` 和 `timeout`。手势时间以毫秒计，`timeout` 需要单位。

```sh
mobileuse run 'return await mobileuse.input.doubletap("@12", { interval: 100 })'
mobileuse run 'return await mobileuse.input.longpress("@12", { duration: 800, timeout: "5s" })'
mobileuse run 'return await mobileuse.input.swipe("up", { distance: 120 })'
mobileuse run 'return await mobileuse.input.swipe("@12", "up")'
mobileuse run 'return await mobileuse.input.swipe({ x: 300, y: 900 }, { x: 600, y: 900 })'
mobileuse run 'return await mobileuse.input.drag("@12", "@25", { hold: 800, duration: 400, pause: 300 })'
mobileuse run 'return await mobileuse.input.drag("@12", "down", { distance: 0.25 })'
mobileuse run 'return await mobileuse.input.gesture({ target: "@12", tracks: [[[0,0.35,0.5],[500,0.2,0.5]],[[0,0.65,0.5],[500,0.8,0.5]]] })'
mobileuse run 'return await mobileuse.input.key("DELETE")'
```

手势默认时长见[双击](doubletap.md)、[长按](longpress.md)、[滑动](swipe.md)和[拖动](drag.md)。只给滑动方向时从屏幕中心开始。按方向移动时，`distance` 用正整数表示像素，用 0 到 1 之间的小数表示比例。指定终点时再传 `distance` 会得到 `INVALID_ARGS` 和 `delivery=not_sent`。滑动的两个端点都要用坐标，拖动可混用引用和坐标。

[自定义手势](gesture.md)接收一个选项对象，`tracks` 直接传数组。省略 `target` 使用全屏物理像素。`end` 默认为 `"up"`。要在结束时[取消仍按下的触点](gesture.md#取消触摸)，用 `mobileuse.input.gesture({ tracks, end: "cancel" })`。多指操作在同一次调用中提交，分次调用会排队。按[旋转示例](gesture.md#在非正方形区域旋转)生成曲线。

[按键](key.md)作用于当前焦点，`BACK` 仅支持 Android。确认输入框已聚焦后，依次退格、提交，再查询提交结果。

```sh
mobileuse run <<'TS'
const results = []
for (const name of ["DELETE", "ENTER"]) {
  const { key, delivery, ui } = await mobileuse.input.key(name)
  results.push({ key, delivery, ui: ui?.kind })
  if (ui?.kind === "unavailable") break
}
return results
TS
```

输入失败时检查异常的 `data.delivery` 和 `data.release`。双击中断时再检查 `data.completedTaps`。值为 1 时先核对单击效果，字段缺失时次数未知。保留回执，避免自动补点或重放。

## 设备与锁

调用 `mobileuse.devices()` 查看设备，`mobileuse.apps({ device })` 扫描指定设备的应用，`mobileuse.locks()` 查看有效锁。各函数直接返回对应命令的 `data`。适用的目标逐项按函数参数、`mobileuse run` 的 `--device`、`--app`、`--lock` 选项和同名 `MOBILEUSE_*` 环境变量的顺序选择。申请锁只按设备选择，解锁时指定的设备须与锁一致。

```sh
mobileuse run 'return await mobileuse.devices()'
```

选定在线设备并设置 `MOBILEUSE_DEVICE` 后，可在脚本内申请锁。设备锁独立于脚本进程，退出不会自动解锁。在 `try` 中使用 `return await`，确保操作完成后才进入 `finally` 释放本次申请的锁。

```sh
mobileuse run <<'TS'
const { lockId } = await mobileuse.lock({ ttl: "5m", note: "检查设备" })
try {
  return await mobileuse.locks()
} finally {
  await mobileuse.unlock({ lock: lockId })
}
TS
```

## 一次采集，多次本地查询

用 `const snapshot = await mobileuse.tree()` 取得冻结快照。`snapshot.tree` 是根节点数组，包含隐藏、视口外和压缩展示时折叠的节点。`snapshot.snapshotId` 和 `snapshot.snapshotPath` 标识这次采集及其完整文件。传入 `mobileuse.tree({ ref, device, app, lock })` 时各项可选，指定 `ref` 后仅返回原节点或页面的当前子树；局部子树根的 `parent` 为 `undefined`，向上查询不会越界到外部祖先。查询全局树时省略 `ref`，显式传入 `ref: undefined` 会报 `INVALID_ARGS`。

本地查询不发 RPC、不落盘、不发布新引用、不推进差异基线，全部支持结构化条件 `{ text, className, testId, exact }`（沿用 [find](find.md) 匹配规则）和同步谓词 `node => boolean`：

- `snapshot.find(criteria)`：按先序遍历搜索整份快照中的全部节点，返回节点数组。
- `node.find(criteria)`：按先序遍历搜索该节点的全部后代（不含自身），返回节点数组。
- `node.closest(criteria)`：沿 `node` 到当前根的路径由近到远查找，返回首个命中节点或 `undefined`。
- `node.parent` 与 `node.children`：读取同一快照内的直接父节点（根为 `undefined`）和直接子节点数组（叶子为 `[]`）。

本地查询返回的节点直接保留快照节点的全部自身字段（`bounds`、`state`、`actions`、`visibility`、平台元数据及 `ext` 等），并补充 `ref`、`parent`、`children` 与查询方法。脚本通过 `return node` 或数组/对象返回节点时，保留全部自身字段与 `ref`，并将 `parent` 序列化为 `"@id"`（根省略）、`children` 序列化为 `["@id", ...]`（叶子为 `[]`），避免循环引用和带出整棵子树；`return snapshot` 和 `return snapshot.tree` 仍保留原始嵌套树结构。

从旧脚本迁移本地查询时，注意字段变化：父引用改读 `node.parent?.ref`，短类名用 `node.simpleName`（`node.className` 保留完整类名），可用性读 `node.state.enabled`，可见性读结构化 `node.visibility`。传给输入、定位或求值的仍是 `node.ref`。实时 `await mobileuse.find(...)` 仍返回精简 `matches` 契约。

在重复列表中按业务内容限定行范围，缺失装饰时返回空数组、重名时保留全部候选，不向上跨行猜测目标。下面的示例先确认唯一标题，再限定在所属行容器内读取文字与勾选图标。

```sh
mobileuse run <<'TS'
const s = await mobileuse.tree()
const titles = s.find({ className: "UILabel", text: "大马简体", exact: true })
if (titles.length !== 1) return { titles }
const row = titles[0].closest({ className: "WMFLanguageCell" })
if (!row) return { titles }
return {
  row,
  labels: row.find({ className: "UILabel" }).map(n => n.text).filter(Boolean),
  checks: row.find({ testId: "checkmark" })
}
TS
```

列表容器发生滚动或复用后，旧 `@ref` 可能已被同一控件复用来显示另一条数据。滚动后应重新采集并按业务文字或标识重新定位目标行，不要沿用滚动前的行引用。

## 等待条件（waitFor）

用 `await mobileuse.waitFor(resolve, options?)` 在开发机按轮询等待页面或应用内状态变化。首轮立即采集新快照并执行 `resolve(snapshot)`，支持同步与异步回调；上一轮回调完全结束后才经过轮询间隔开始下一轮，轮次不重入。轮询间隔与执行回调期间会释放设备队列，因此可在回调内调用同一设备的只读 `mobileuse.eval(...)`。

- 返回值判定：回调最终结果为 `undefined`、`null`、`false` 或空数组 `[]` 时继续轮询；为 `true`、非空数组、节点或业务对象时立即原样返回（节点仍保留 `.find()`、`.closest()` 等本地查询能力）。
- 失败传播：回调同步抛错、Promise 拒绝或采集失败（如 `DISCONNECTED`、`APP_NOT_FOREGROUND`）时立即向上传播；总截止时间到期未满足条件时抛出 `TIMEOUT`。
- 选项：`options` 可透传 `device`、`app`、`lock`、`ref`，并支持：
  - `timeout`：总截止时间时长字符串（如 `"15s"`），默认继承 `run --timeout`（未传时为 `"10s"`）；单轮采集超时同时受剩余时间截断。
  - `interval`：两轮之间的等待间隔时长字符串（如 `"250ms"`），默认 `"250ms"`。
  - `signal`：可选 `AbortSignal`，取消时立即中止当前等待或采集并抛出 `signal.reason`（默认 `AbortError`），不再发起新一轮。

每次成功返回的全局采集都会推进同一会话的差异基线（传入 `ref` 做局部子树等待时保留原基线）。旧快照的值不会随页面刷新改变。

已持锁并选定 Android Demo 计数器页面时，先采集旧快照并点击一次，再用 `waitFor` 等待计数更新：

```sh
mobileuse run <<'TS'
const before = await mobileuse.tree()
const buttons = before.find({ testId: "state-counter-increment" })
const [button] = buttons
if (buttons.length !== 1 || !button) return { buttons }
const beforeText = before.find({ testId: "state-counter-current-value" })[0]?.text
await mobileuse.input.tap(button.ref)
const updated = await mobileuse.waitFor(
  s => s.find({ testId: "state-counter-current-value" }).find(n => n.text !== beforeText),
  { timeout: "5s", interval: "200ms" }
)
return { before: beforeText, after: updated.text, ref: updated.ref }
TS
```

同一组件内等待多个条件成立，或等待加载节点消失：

```sh
mobileuse run <<'TS'
const cards = await mobileuse.waitFor(s =>
  s.find({ className: "ProductCard" }).filter(card =>
    card.find({ text: "键盘", exact: true }).length > 0 &&
    card.find(n => n.text === "加入购物车").length > 0
  )
)
await mobileuse.waitFor(s => s.find({ testId: "loading" }).length === 0)
return cards.map(card => card.ref)
TS
```

结合应用内只读求值等待业务状态就绪：

```sh
mobileuse run <<'TS'
return await mobileuse.waitFor(async s => {
  const fields = s.find({ testId: "input_user" })
  if (fields.length !== 1) return false
  const [field] = fields
  const result = await mobileuse.eval({
    target: field.ref,
    code: "(self as android.widget.TextView).text.toString()"
  })
  return result.value === "alice" ? field : false
})
TS
```

`waitFor` 的回调会重复执行，应只在回调内做只读观察。点击、滑动、输入、提交等有副作用的命令应放在 `waitFor` 之外显式编排；等待超时或取消不会撤销已发出的命令，也禁止在结果未知时自动重放。

## 实时查询与源码定位

`mobileuse.find({ text, className, testId, exact })` 每次采集完整界面，返回 `matches`、`snapshotId` 和 `snapshotPath`。前三个条件至少提供一个，多个条件须同时满足。`exact` 只影响文本匹配。未命中时 `matches` 为空数组。匹配规则和可见性见 [find](find.md)。

已持锁并选定前台应用时，以下示例在 Android Demo 计数器页面查找递增按钮。只有唯一匹配时才定位源码。

```sh
mobileuse run <<'TS'
const { matches } = await mobileuse.find({ testId: "state-counter-increment" })
const [button] = matches
if (matches.length !== 1 || !button) return matches
return await mobileuse.locate(button.ref)
TS
```

`mobileuse.locate(ref, { device, app, lock })` 的第二个参数可省略。它复核原节点，返回 `ref` 和 `location`，不发布新快照。`location.kind` 为 `unavailable` 时查看 `reason`，其他来源见 [locate](locate.md)。

## 跨设备查询

同一设备的查询和定位串行执行。不同设备可用 `Promise.all` 并行查询。将已取得的两把锁分别导出为 `FIRST_LOCK` 和 `SECOND_LOCK`。示例由锁确定设备，要求各设备能唯一选定应用，并且未设置 `MOBILEUSE_DEVICE`。

```sh
mobileuse run <<'TS'
const locks = [process.env.FIRST_LOCK, process.env.SECOND_LOCK]
return await Promise.all(locks.map(async lock => {
  if (!lock) throw new Error("缺少设备锁")
  const { matches } = await mobileuse.find({ lock, text: "登录", exact: true })
  return matches.length
}))
TS
```

## 应用内求值

TypeScript 在开发机上运行。`mobileuse.eval({ code })` 将 Kotlin、Swift 或 Dart 片段发给目标应用，也可以用 `file` 代替 `code`，相对路径从当前工作目录解析。用 `target` 传入普通 CLI 或脚本取得的 `@ref` 或对象句柄。可指定 `device`、`app`、`lock`、`timeout`、`runtime`、`thread` 和 `library`，选择规则见 [eval](eval.md#选择运行时)。

外层 `await mobileuse.eval(...)` 等待命令回执。应用内的异步调用遵循[片段的等待规则](eval.md#等待异步结果)。在 Flutter Demo 的 eval 页面持锁并选定应用后，以下脚本先等待 Dart 的 Future 返回对象，再通过句柄读取计数。仅在初值为 7 时增加 5，最后一次读取应得到 12。

```sh
mobileuse run --timeout 30s <<'TS'
const repo = await mobileuse.eval({ library: "eval_repo.dart", code: "Future.value(EvalRepo.instance)" })
const target = repo.value.handle
const read = async () => (await mobileuse.eval({ target, code: "self._secretCount" })).value
const before = await read()
if (before === 7) await mobileuse.eval({ target, code: "self.bump(5)" })
return { before, after: await read() }
TS
```

捕获异常后检查 `error.data.execution`。未捕获时还可从 `error.data.commands` 查看此前各次求值的状态、成功时的线程和绑定目标。`not_started` 时按错误码修正参数、代码或绑定。`failed` 时异常之前的写入可能保留，`unknown` 时请求已写出且缺少确定回执。后两种情况都先用只读表达式或界面核对业务值，避免重复写入。句柄失效时重新获取对象并检查身份，保留目标绑定。

<!-- Generated by MobileUse: 0f8c335ea66f5802f40f738fbc5487d39e8112d009fc27188937f1700c7f4edf -->
