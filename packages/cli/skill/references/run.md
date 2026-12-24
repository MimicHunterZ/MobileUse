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

脚本不会自动补写 `await`。有依赖的操作逐条等待，独立任务可用 `await Promise.all(...)`。脚本返回后，普通定时器和监听器不会延长运行时间。
