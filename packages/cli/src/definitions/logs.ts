import type { LogQueryResult } from "@mimichunterz/mobileuse-protocol";
import { appOption, targetOptions, timeoutOption } from "./options.ts";
import { type CommandSpec, choice, type Option } from "./types.ts";

export type LogProtocol = Pick<
  typeof import("@mimichunterz/mobileuse-protocol"),
  | "LogLevels"
  | "LogScopes"
  | "DEFAULT_LOG_SCOPE"
  | "DEFAULT_LOG_BUFFER"
  | "DEFAULT_SYSTEM_LOG_BUFFER"
  | "parseLogBytes"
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
      description: "本锁所有应用共享的日志容量",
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

export function logCommands(protocol: LogProtocol) {
  const logAppOption = {
    ...appOption,
    inheritEnv: ({ values: { after, launch, scope }, booleans }) =>
      !booleans.has("clear") &&
      after === undefined &&
      launch === undefined &&
      (scope ?? protocol.DEFAULT_LOG_SCOPE) === "app",
  } as const satisfies Option;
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
      value: choice(protocol.LogScopes, "目标会话、系统或全部记录。all 包含未绑定会话的应用输出"),
      runtimeDefault: protocol.DEFAULT_LOG_SCOPE,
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
    {
      name: "filter",
      kind: "value",
      value: {
        syntax: "<query>",
        description: "Android Studio Logcat 或 Xcode 控制台表达式，默认忽略大小写",
      },
      description: "按当前设备的控制台条件筛选记录",
    },
    {
      name: "match-case",
      scriptName: "matchCase",
      kind: "flag",
      description: "让 --filter 区分大小写",
    },
    {
      name: "project-apps",
      scriptName: "projectApps",
      kind: "value",
      value: { syntax: "<ids>", description: "逗号分隔的项目应用 ID" },
      description: "为 Android 的 package:mine 提供项目应用列表",
    },
  ] as const satisfies readonly Option[];
  const usages = [{ args: [], options: [] }] as const;
  const conditions = ["持有设备锁。查询已保留的日志无需应用在线。"];
  const scope =
    "多个筛选条件取交集。--scope system 和 --scope all 不能与 --app 同用。--match-case 和 --project-apps 需要 --filter。";
  return {
    logs: {
      summary: "查询应用和系统日志，确认采集就绪或清空本锁的内存记录。",
      options: [
        ...filters,
        { name: "mark", kind: "flag", description: "确认目标应用日志通道，返回当前位置" },
        {
          name: "launch",
          kind: "value",
          value: { syntax: "<bundle-id>", description: "已安装且尚未启动的 iOS 模拟器应用" },
          description: "开启设备日志后启动应用，同时读取标准输出和标准错误",
        },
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
        "--mark、--clear、--launch 互斥，均不能与筛选、--wait 或 --follow 同用。只有 --mark 可同时指定 --app。",
        "--wait 额外延长单次请求时限，与 --timeout 的和需在单次 RPC 超时范围内。--follow 只在首次请求时续锁，后续等待与分页均不续锁。",
      ],
      output: {
        format: "json",
        result: "logs",
        fields: {
          deviceId: "设备标识",
          state: "所选来源的采集状态，scope all 返回整条采集流的状态",
          launched: "仅 --launch 成功时返回，endCursor 位于启动前",
          "launched.appId": "已启动的应用标识",
          "launched.pid": "该次启动的进程号",
          entries: "按接收顺序排列的匹配记录，无匹配时为空",
          endCursor: "本页已扫描到的位置，传给 --after 续读。--mark 返回此处的游标",
          until: "本次读取的结束位置，导出时固定此位置",
          hasMore: "该结束位置之前还有记录待扫描",
          sources: "各来源的状态和原因",
          gaps: "采集缺口、缓冲区淘汰提示和对应的恢复位置",
          unclassified: "无法确认应用归属的记录数",
        } satisfies Record<
          keyof LogQueryResult | `launched.${keyof NonNullable<LogQueryResult["launched"]>}`,
          string
        >,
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
          "成功时 `data.output` 为绝对路径，`written` 为已写入的完整记录数，`complete` 为 true，`endCursor` 为导出结束位置，`gaps` 列出采集缺口和缓冲区淘汰提示。`deviceId`、`state`、`sources` 和 `unclassified` 与首个查询响应一致。",
      },
    },
  } as const satisfies Record<string, CommandSpec>;
}
