import type { Option } from "./types.ts";

export const queryOptions = [
  { name: "help", alias: "-h", kind: "flag", description: "查看全部命令用法，无需补齐执行参数" },
  {
    name: "version",
    alias: "-v",
    kind: "flag",
    description: "查看 CLI、守护进程和协议版本，优先于帮助",
  },
] as const satisfies readonly Option[];

export const deviceOption = {
  name: "device",
  alias: "-d",
  kind: "value",
  env: "MOBILEUSE_DEVICE",
  value: { syntax: "<id>", description: "设备标识" },
  description: "选择设备，持锁时须与锁绑定的设备一致",
} as const satisfies Option;

export const appOption = {
  name: "app",
  alias: "-a",
  kind: "value",
  env: "MOBILEUSE_APP",
  value: { syntax: "<appId>[:<pid>]", description: "应用标识和可选的进程号" },
  description: "选择应用，多进程时指定 PID。也可使用 mobileuse apps 返回的完整目标",
} as const satisfies Option;

export const lockOption = {
  name: "lock",
  alias: "-l",
  kind: "value",
  env: "MOBILEUSE_LOCK",
  value: { syntax: "<lockId>", description: "设备锁标识" },
  description: "复用本次任务持有的设备锁",
} as const satisfies Option;

export const fileOption = {
  name: "file",
  kind: "value",
  value: { syntax: "path", description: "开发机上的 UTF-8 文件路径" },
  description: "从文件读取代码",
} as const satisfies Option;

export const timeoutOption = {
  name: "timeout",
  kind: "value",
  default: "10s",
  value: { syntax: "<duration>", description: "正整数，后接单位", duration: "timeout" },
  description: "单次调用超时",
} as const satisfies Option;

export const prettyOption = {
  name: "pretty",
  kind: "flag",
  description: "缩进 JSON，保留原输出格式",
} as const satisfies Option;

export const commonOptions = [timeoutOption, prettyOption] as const;
export const targetOptions = [deviceOption, appOption, lockOption, ...commonOptions] as const;
export const globalOptions = [...targetOptions, ...queryOptions] as const;
