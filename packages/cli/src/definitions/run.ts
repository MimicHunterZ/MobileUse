import { commonOptions, fileOption } from "./options.ts";
import type { CommandSpec } from "./types.ts";

export const runCommand = {
  summary: "在开发机执行 TypeScript 脚本，返回脚本选取的 JSON 数据。",
  options: commonOptions,
  usages: [
    {
      args: [
        {
          syntax: "code",
          optional: true,
          description: "内联代码，未指定代码和文件时从标准输入读取",
        },
      ],
      options: [fileOption],
    },
  ],
  conditions: ["需要 Node.js 24 或更高版本。每次调用在独立子进程中以调用方权限运行。"],
  constraints: [
    "内联代码和 `--file` 互斥。",
    "支持可擦除的 TypeScript 类型、顶层 await 和 return。运行前不做类型检查。",
    "--timeout 用于单条命令，脚本总时长由调用方控制。",
  ],
  output: {
    format: "dynamic",
    result: "run",
    description: "成功时 `data` 为脚本通过 `return` 选取的任意 JSON 值。未返回值时为 `null`。",
  },
} as const satisfies CommandSpec;
