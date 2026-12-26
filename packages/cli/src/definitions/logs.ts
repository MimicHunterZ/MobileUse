import type { LogsResult } from "@mimichunterz/mobileuse-protocol";
import { appOption, targetOptions, timeoutOption } from "./options.ts";
import { type CommandSpec, choice, type Option } from "./types.ts";

export type LogProtocol = Pick<
  typeof import("@mimichunterz/mobileuse-protocol"),
  "LogLevels" | "LogScopes" | "DEFAULT_LOG_BUFFER" | "DEFAULT_SYSTEM_LOG_BUFFER" | "parseLogBytes"
>;

export function logBufferOptions(protocol: LogProtocol) {
  const value = {
    syntax: "<size>",
    description: "正整数后接 B、KiB 或 MiB",
    parse: (raw: string) => (protocol.parseLogBytes(raw) === undefined ? undefined : raw),
  };
  return [
    {
      name: "log-buffer",
      scriptName: "logBuffer",
      kind: "value",
      value,
      env: "MOBILEUSE_LOG_BUFFER",
      runtimeDefault: protocol.DEFAULT_LOG_BUFFER,
      description: "本锁所有已选应用共享的日志容量",
    },
    {
      name: "system-log-buffer",
      scriptName: "systemLogBuffer",
      kind: "value",
      value,
      env: "MOBILEUSE_SYSTEM_LOG_BUFFER",
      runtimeDefault: protocol.DEFAULT_SYSTEM_LOG_BUFFER,
      description: "本锁的系统日志容量",
    },
  ] as const satisfies readonly Option[];
}

const logAppOption = {
  ...appOption,
  inheritEnv: ({ values: { after, scope }, booleans }) =>
    !booleans.has("clear") && after === undefined && (scope === undefined || scope === "app"),
} as const satisfies Option;

export function logCommands(protocol: LogProtocol) {
  const duration = { ...timeoutOption.value, duration: "interval" } as const;
  const filters = [
    ...targetOptions.map((option) => (option.name === "app" ? logAppOption : option)),
    {
      name: "after",
      kind: "value",
      value: { syntax: "<cursor>", description: "同一把锁下有效的日志游标" },
      description: "从该位置之后开始读取",
    },
    {
      name: "since",
      kind: "value",
      value: duration,
      description: "按守护进程接收时间回看最近一段",
    },
    {
      name: "scope",
      kind: "value",
      value: choice(protocol.LogScopes, "指定应用、系统服务或本锁各已选应用与系统的合并记录"),
      runtimeDefault: "app",
      description: "选择来源",
    },
    {
      name: "level",
      kind: "value",
      value: choice(protocol.LogLevels, "按列表从低至高"),
      description: "只返回达到该级别的日志",
    },
    {
      name: "tag",
      kind: "value",
      value: { syntax: "<tag>", description: "Android 标签或 iOS category" },
      description: "全等匹配",
    },
    {
      name: "text",
      kind: "value",
      value: { syntax: "<text>", description: "区分大小写的子串" },
      description: "筛选日志正文",
    },
  ] as const satisfies readonly Option[];
  const usages = [{ args: [], options: [] }] as const;
  const conditions = ["持有设备锁。查询已保留的日志无需应用在线。"];
  const scope = "指定多个筛选条件时取交集。--scope system 和 --scope all 不能与 --app 同用。";
  return {
    logs: {
      summary: "查询本锁的应用和系统日志，确认采集就绪或清空内存记录。",
      options: [
        ...filters,
        { name: "mark", kind: "flag", description: "确认目标应用日志通道，返回当前位置" },
        {
          name: "wait",
          kind: "value",
          value: duration,
          description: "到达末尾且无匹配时，等待首条匹配",
        },
        {
          name: "follow",
          kind: "flag",
          scriptName: false,
          description: "持续读取并按页输出 JSON 信封",
        },
        { name: "clear", kind: "flag", description: "清空本锁全部来源，原游标失效" },
      ],
      usages,
      conditions,
      constraints: [
        scope,
        "--mark 和 --clear 互斥，两者均不能与筛选、--wait 或 --follow 同用。--mark 可选应用，--clear 不接受 --app。",
        "--wait 额外延长单次请求时限，与 --timeout 的和需在单次 RPC 超时范围内。--follow 只在首次请求时续锁，后续等待与分页均不续锁。",
      ],
      output: {
        format: "json",
        result: "logs",
        fields: {
          deviceId: "设备标识",
          state: "所选来源的采集状态，scope all 返回整条采集流的状态",
          entries: "按接收顺序排列的匹配记录，无匹配时为空",
          endCursor: "本页已扫描到的位置，传给 --after 续读。--mark 返回此处的游标",
          until: "本次读取的结束位置，导出时固定此位置",
          hasMore: "该结束位置之前还有记录待扫描",
          sources: "各来源的状态和原因",
          gaps: "读取范围内的已知缺口、受影响来源和恢复位置",
          unclassified: "无法确认来源的记录数",
        } satisfies Record<keyof LogsResult, string>,
      },
    },
    "logs export": {
      summary: "将当前可读的日志按接收顺序导出到开发机上的 JSON Lines 文件。",
      options: [
        ...filters,
        {
          name: "output",
          kind: "value",
          required: true,
          value: { syntax: "<path>", description: "新建 UTF-8 文件，父目录须存在" },
          description: "导出路径",
        },
      ],
      usages,
      conditions,
      constraints: [scope, "仅导出首个响应的结束位置之前的记录。已有文件不会被覆盖。"],
      output: {
        format: "dynamic",
        result: "logs export",
        description:
          "成功时 `data.output` 为绝对路径，`written` 为已写入的完整记录数，`complete` 为 true，`endCursor` 为导出结束位置，`gaps` 列出导出范围内的已知缺口。`deviceId`、`state`、`sources` 和 `unclassified` 与首个查询响应一致。",
      },
    },
  } as const satisfies Record<string, CommandSpec>;
}
