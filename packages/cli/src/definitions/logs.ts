import type { LogRecord } from "@mimichunterz/mobileuse-protocol";
import { appOption, deviceOption, lockOption, timeoutOption } from "./options.ts";
import { type CommandSpec, choice } from "./types.ts";

export type LogsProtocol = Pick<typeof import("@mimichunterz/mobileuse-protocol"), "LogLevels">;

const id = {
  syntax: "<id>",
  numeric: true,
  description: "非负十进制整数",
  parse(raw: string) {
    return /^\d+$/.test(raw) && Number.isSafeInteger(Number(raw)) ? Number(raw) : undefined;
  },
} as const;

export function logsCommand(protocol: LogsProtocol) {
  return {
    summary: "查询或实时监听 Android 和 iOS 模拟器日志。",
    options: [
      deviceOption,
      lockOption,
      timeoutOption,
      { name: "follow", kind: "flag", description: "监听新增记录，就绪通知写入 stderr" },
      {
        name: "launch",
        kind: "flag",
        description: "监听就绪后启动指定应用，iOS 模拟器同时接收应用标准流",
      },
      {
        ...appOption,
        multiple: true,
        value: { syntax: "<appId>", description: "包名或 Bundle ID" },
        description: "按平台可识别的应用归属筛选，默认读取 MOBILEUSE_APP",
      },
      {
        name: "process",
        kind: "value",
        multiple: true,
        value: { syntax: "<name>", description: "进程名" },
        description: "精确匹配进程",
      },
      { name: "pid", kind: "value", multiple: true, value: id, description: "进程 ID" },
      { name: "tid", kind: "value", multiple: true, value: id, description: "线程 ID" },
      {
        name: "tag",
        kind: "value",
        multiple: true,
        value: { syntax: "<tag>", description: "Android Tag 或 iOS Category" },
        description: "精确匹配标签",
      },
      {
        name: "level",
        kind: "value",
        multiple: true,
        value: choice(protocol.LogLevels, "由低到高"),
        description: "最低日志级别",
      },
      {
        name: "text",
        kind: "value",
        multiple: true,
        value: { syntax: "<text>", description: "区分大小写的子串" },
        description: "正文包含指定文本",
      },
      {
        name: "since",
        kind: "value",
        multiple: true,
        value: { syntax: "<duration>", description: "正整数，后接单位", duration: "since" },
        description: "按日志产生时间回查",
      },
    ],
    usages: [{ args: [], options: [] }],
    conditions: ["持有目标设备的锁。无需连接 SDK 或选定前台应用。"],
    constraints: [
      "--launch 要求 --follow 和一个 --app。目标已运行时返回 DEVICE_BUSY，保留原进程。",
      "筛选项可重复，同一字段取并集，不同字段取交集。未指定应用时查询设备范围。缺少对应字段的记录不匹配该筛选项。",
      "默认读取系统仍保留的历史，读完退出。--follow 只读取新增记录，配合 --since 也不回放历史。",
      "iOS 模拟器上，本次 --launch 启动的应用标准流产生于查询开始后，即使缺少 timestamp 也匹配 --since。",
      "--timeout 限制整次调用，收到消息不重置。到期返回 TIMEOUT（退出码 7），此前的记录仍可使用。",
    ],
    output: {
      format: "jsonl",
      result: "logs",
      fields: {
        source: "平台来源",
        timestamp: "Logcat 和统一日志记录的产生时间（UTC）",
        receivedAt: "标准流缺少原始时间，仅提供开发机接收时间（UTC）",
        app: "Android 包名或 iOS Bundle ID",
        process: "进程名",
        pid: "进程 ID",
        tid: "线程 ID",
        uid: "平台用户 ID",
        level: "统一日志级别",
        nativeLevel: "原始日志级别",
        tag: "Android Tag 或 iOS Category",
        buffer: "Android Logcat 缓冲区",
        subsystem: "iOS 子系统",
        category: "iOS 类别",
        library: "iOS 产生日志的库或可执行文件名",
        message: "完整正文，内部换行在 JSON 中转义",
      } satisfies Record<keyof LogRecord, string>,
    },
  } as const satisfies CommandSpec;
}
