## 示例

短脚本可直接传入参数。多行脚本可用带引号的 heredoc，避免 Shell 展开脚本中的变量。

```sh
muse run 'return await Promise.resolve({ count: 3 })'

muse run <<'TS'
const values: number[] = await Promise.resolve([2, 4, 6])
console.log("样本数", values.length)
return values.filter(value => value > 2)
TS
```

第二个示例的 `data` 为 `[4,6]`。脚本日志和直接写入的标准输出都进入 stderr，stdout 只含一个 JSON 信封。

## 脚本文件与导入

把下面的代码保存为 `task.ts`，运行 `muse run --file task.ts`，返回的 `data` 为 `"task.ts"`。

```ts
import { basename } from "node:path"

const path: string = import.meta.filename
return basename(path)
```

三种入口都支持静态导入 Node.js 内置模块、本地 TypeScript 模块和已安装的 npm 包。相对路径和 npm 包按 Node.js 的模块规则解析。内联代码和标准输入以当前工作目录为起点，文件脚本以脚本所在目录为起点。例如，`muse run --file scripts/task.ts` 中的 `import { next } from "./helper.ts"` 加载 `scripts/helper.ts`。每次运行都会重新加载模块，无需安装 TypeScript 或创建 `tsconfig.json`。

## 失败处理

语法错误、未捕获异常、未处理的 Promise 拒绝和子进程异常退出都会返回失败信封与非零退出码。按 `error.message` 和 `error.data.source` 确认来源。Node.js 提供错误位置时，查看 `error.data.line`、`error.data.column` 和 `error.data.stack`。子进程提前退出时检查 `error.data.exitCode` 和 `error.data.signal`。

脚本不会自动补写 `await`。有依赖的操作逐条等待，独立任务可用 `await Promise.all(...)`。脚本正常返回前等待已发起的 MobileUse 命令完成。普通定时器和监听器不会延长运行时间。

命令失败会抛出带有 `code`、`message` 和可选 `data` 的异常。脚本可捕获异常并继续。运行失败时，`error.data.commands` 按调用顺序列出命令名和已知状态。检查 `succeeded` 的锁回执、`failed` 的错误码与数据。子进程退出时仍为 `pending` 的命令可能已经执行，先用 `muse locks` 核对锁状态。

## 设备与锁

调用 `muse.devices()` 查看设备，`muse.apps({ device })` 扫描指定设备的应用，`muse.locks()` 查看有效锁。各函数直接返回对应命令的 `data`。适用的目标逐项按函数参数、`muse run` 的 `--device`、`--app`、`--lock` 选项和同名 `MUSE_*` 环境变量的顺序选择。申请锁只按设备选择，解锁时指定的设备须与锁一致。

```sh
muse run 'return await muse.devices()'
```

选定在线设备并设置 `MUSE_DEVICE` 后，可在脚本内申请锁。设备锁独立于脚本进程，退出不会自动解锁。在 `try` 中使用 `return await`，确保操作完成后才进入 `finally` 释放本次申请的锁。

```sh
muse run <<'TS'
const { lockId } = await muse.lock({ ttl: "5m", note: "检查设备" })
try {
  return await muse.locks()
} finally {
  await muse.unlock({ lock: lockId })
}
TS
```
