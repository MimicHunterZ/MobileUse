import type { EvalResult } from "@mimichunterz/mobileuse-protocol";
import { targetOptions } from "./options.ts";
import { nodeRef } from "./targets.ts";
import type { CommandSpec, Option } from "./types.ts";

export type EvalProtocol = Pick<
  typeof import("@mimichunterz/mobileuse-protocol"),
  "EvalRuntimes" | "EvalThreads"
>;

const file = {
  name: "file",
  kind: "value",
  value: { syntax: "path", description: "开发机上的 UTF-8 文件路径" },
  description: "从文件读取代码",
} as const satisfies Option;

function choice<T extends string>(values: readonly T[], description: string) {
  return {
    syntax: values.join("|"),
    description,
    parse: (raw: string) => values.find((value) => raw === value),
  };
}

export function evalOptions(protocol: EvalProtocol) {
  return {
    runtime: {
      name: "runtime",
      kind: "value",
      value: choice(protocol.EvalRuntimes, "native 执行 Kotlin 或 Swift，flutter 执行 Dart"),
      description: "指定运行时",
    },
    thread: {
      name: "thread",
      kind: "value",
      value: choice(protocol.EvalThreads, "原生访问 UI 选 main，耗时计算选 worker"),
      description: "指定执行线程",
    },
  } as const satisfies Record<string, Option>;
}

export function evalCommand(protocol: EvalProtocol) {
  const { runtime, thread } = evalOptions(protocol);
  return {
    summary: "在已连接的应用中执行 Kotlin、Swift 或 Dart，检查或修改运行中的对象。",
    options: [
      ...targetOptions,
      file,
      runtime,
      {
        name: "library",
        kind: "value",
        value: { syntax: "<uri-or-suffix>", description: "完整库 URI 或唯一匹配的路径后缀" },
        description: "仅限 Dart，切换求值作用域",
      },
      thread,
    ],
    usages: [
      {
        args: [
          {
            syntax: `${nodeRef.syntax}|obj_…`,
            optional: true,
            description: `${nodeRef.description}，或同一会话内求值返回的对象句柄`,
          },
          {
            syntax: "code",
            optional: true,
            alternative: file,
            description: "作为一个参数传入的内联代码",
          },
        ],
        options: [],
      },
    ],
    conditions: [
      "持有设备锁，选定唯一的已连接 Debug 应用。Android 允许后台求值。iOS 模拟器需在 macOS 上运行，原生与 Flutter 求值都要求应用在前台。",
    ],
    constraints: [
      "内联代码和 `--file` 必须二选一，代码不能为空或全为空白。代码以减号开头时，先写完选项，再加 `--` 结束选项解析。",
      "指定的运行时、目标归属、文件后缀与宿主平台须一致。Flutter 仅支持 main。原生绑定目标时默认 main，省略目标时默认 worker。",
      "读取文件、排队、编译、调试器附着和执行共用 `--timeout` 的时间。",
    ],
    output: {
      format: "json",
      result: "eval",
      fields: {
        target: "绑定目标时返回原节点引用或对象句柄",
        thread: "实际执行线程，Flutter 的 main 指目标 UI Isolate",
        value: "片段返回值，空值或无返回值时为 null",
      } satisfies Record<keyof EvalResult, string>,
    },
  } as const satisfies CommandSpec;
}
