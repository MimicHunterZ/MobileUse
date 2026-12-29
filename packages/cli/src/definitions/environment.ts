import type {
  AppProtocolMismatch,
  AppsListResult,
  AppView,
  DaemonStatusResult,
  DaemonStopResult,
  DevicesListResult,
  DeviceView,
  LockListResult,
  LockReleaseResult,
  LockView,
} from "@mimichunterz/mobileuse-protocol";
import { commonOptions, deviceOption, lockOption, prettyOption, timeoutOption } from "./options.ts";
import type { CommandSpec } from "./types.ts";

const noOperands = [{ args: [], options: [] }] as const;
const daemonConditions = [
  "仅连接当前 MOBILEUSE_HOME 下已有的守护进程。未连接时由 CLI 返回本地结果，退出码为 0。",
];

const lockFields = {
  lockId: "设备锁标识",
  deviceId: "锁绑定的设备",
  note: "申请时的备注",
  since: "申请时间（ISO 8601）",
  expiresIn: "剩余有效时长",
} satisfies Record<keyof LockView, string>;

function nestedLockFields(prefix: string) {
  return Object.fromEntries(
    Object.entries(lockFields).map(([key, description]) => [`${prefix}.${key}`, description]),
  );
}

export const environmentCommands = {
  devices: {
    summary: "列出已发现的设备及各自的锁状态。",
    options: commonOptions,
    usages: noOperands,
    conditions: ["无需设备锁或应用连接。"],
    constraints: [],
    output: {
      format: "json",
      result: "devices",
      fields: {
        devices: "全部已发现的设备",
        "devices[].id": "设备标识，可传给 --device",
        "devices[].platform": "设备平台",
        "devices[].model": "设备型号",
        "devices[].osVersion": "系统版本",
        "devices[].state": "设备连接状态",
        "devices[].lock": "有效设备锁，无锁时为 null",
        ...nestedLockFields("devices[].lock"),
      } satisfies Record<keyof DevicesListResult | `devices[].${keyof DeviceView}`, string>,
    },
  },
  apps: {
    summary: "扫描并列出与守护进程建立 SDK 会话的应用进程。",
    options: [...commonOptions, deviceOption],
    usages: noOperands,
    conditions: ["无需设备锁。"],
    constraints: ["用 --device 或 MOBILEUSE_DEVICE 限定设备，省略时扫描全部设备。"],
    output: {
      format: "json",
      result: "apps",
      fields: {
        apps: "已连接的应用进程，含后台进程",
        protocolMismatches: "同时发现的协议不兼容进程",
        "protocolMismatches[].deviceId": "所属设备",
        "protocolMismatches[].appId": "应用标识",
        "protocolMismatches[].pid": "进程号",
        "protocolMismatches[].sdkProtocol": "应用内 SDK 的协议版本",
        "protocolMismatches[].mobileuseDaemonProtocol": "运行中 mobileuse-daemon 的协议版本",
        "protocolMismatches[].message": "版本冲突和升级建议",
        "apps[].target": "完整目标，可传给 --app。同一设备上的同一应用有多个进程时含 PID",
        "apps[].deviceId": "所属设备",
        "apps[].appId": "应用标识",
        "apps[].name": "应用名称",
        "apps[].version": "应用版本",
        "apps[].pid": "进程号",
        "apps[].platform": "应用平台",
        "apps[].modules": "SDK 声明的模块名",
        "apps[].foreground": "应用报告的前台状态",
      } satisfies Record<
        | keyof AppsListResult
        | `protocolMismatches[].${keyof AppProtocolMismatch}`
        | `apps[].${keyof AppView}`,
        string
      >,
    },
  },
  lock: {
    summary: "为本次任务申请整台设备的独占锁。",
    options: [
      ...commonOptions,
      deviceOption,
      {
        name: "ttl",
        kind: "value",
        value: { ...timeoutOption.value, duration: "ttl" },
        description: "锁的有效时长，每次续期重新计时",
      },
      {
        name: "note",
        kind: "value",
        value: { syntax: "<text>", minLength: 0, description: "可为空，省略时为空字符串" },
        description: "持有者或任务备注",
      },
    ],
    usages: noOperands,
    conditions: [
      "无需连接应用。用 --device 或 MOBILEUSE_DEVICE 指定设备，省略时须恰有一台在线设备。",
    ],
    constraints: [],
    output: {
      format: "json",
      result: "lock",
      fields: lockFields,
    },
  },
  locks: {
    summary: "查看全部有效设备锁的备注和剩余时间。",
    options: commonOptions,
    usages: noOperands,
    conditions: ["无需设备锁。查询不会续期。"],
    constraints: [],
    output: {
      format: "json",
      result: "locks",
      fields: {
        locks: "全部有效设备锁",
        ...nestedLockFields("locks[]"),
      } satisfies Record<keyof LockListResult, string>,
    },
  },
  unlock: {
    summary: "释放本次任务持有的锁，或按设备强制解锁。",
    options: [
      ...commonOptions,
      deviceOption,
      lockOption,
      { name: "force", kind: "flag", description: "按设备强制解锁，忽略锁标识" },
    ],
    usages: noOperands,
    conditions: ["普通解锁需要 --lock 或 MOBILEUSE_LOCK。若指定设备，必须与锁绑定的设备一致。"],
    constraints: [
      "--force 按 --device 或 MOBILEUSE_DEVICE 选设备，两者都省略时须恰有一台在线设备。",
    ],
    output: {
      format: "json",
      result: "unlock",
      fields: {
        released: "是否已释放",
        deviceId: "解除锁定的设备",
        lockId: "实际释放的设备锁",
      } satisfies Record<keyof LockReleaseResult, string>,
    },
  },
  "setup android": {
    summary: "检查本机 Android 编译环境，安装或修复 Kotlin 求值工具链。",
    options: [prettyOption],
    usages: noOperands,
    conditions: [
      "仅在开发机运行，无需设备或守护进程。需要 JDK（java、jar）、Android SDK Platform 和 Build Tools。",
    ],
    constraints: [
      "在当前 MOBILEUSE_HOME（默认 ~/.mobileuse）下校验配套版本。依次复用已有安装、Gradle 与 Maven 缓存、KOTLIN_HOME 和 Android Studio 的匹配文件，缺件从 Maven Central 下载。",
    ],
    output: {
      format: "dynamic",
      result: "setup android",
      description:
        "成功时 `data.path` 为工具链目录，`data.compilerVersion` 为编译器版本，`data.snippetVersion` 为片段标准库版本。`data.android` 和 `data.d8` 为选用的 Android 平台和 D8 JAR 路径。仅在清理失败时返回 `data.warnings`，字符串数组中列出相关路径和原因。",
    },
  },
  "skill install": {
    summary: "安装或更新当前 CLI 随附的 mobileuse Skill。",
    options: [
      prettyOption,
      {
        name: "dir",
        kind: "value",
        value: { syntax: "path", description: "Skill 父目录" },
        runtimeDefault: "~/.agents/skills",
        description: "在指定目录下安装 mobileuse",
      },
    ],
    usages: noOperands,
    conditions: ["仅写入开发机，无需设备、守护进程或网络。"],
    constraints: ["已有目录仅在全部文件均为完整的 MobileUse 生成文件时才可更新。"],
    output: {
      format: "dynamic",
      result: "skill install",
      description: "成功时 `data.path` 为安装目录的绝对路径，`data.version` 为随包 Skill 版本。",
    },
  },
  "daemon status": {
    summary: "查看守护进程的运行状态、版本和连接统计。",
    options: commonOptions,
    usages: noOperands,
    conditions: daemonConditions,
    constraints: [],
    output: {
      format: "json",
      result: "daemon status",
      offline: { running: false },
      fields: {
        running: "是否已连接运行中的守护进程",
        version: "正在运行的 mobileuse-daemon 版本",
        protocol: "RPC 协议版本",
        pid: "守护进程的进程号",
        uptimeMs: "运行时长（毫秒）",
        devices: "已发现的设备数",
        apps: "已连接的应用进程数",
        locks: "有效设备锁数量",
      } satisfies Record<keyof DaemonStatusResult, string>,
    },
  },
  "daemon stop": {
    summary: "请求停止守护进程，断开应用会话并释放设备锁。",
    options: commonOptions,
    usages: noOperands,
    conditions: daemonConditions,
    constraints: [],
    output: {
      format: "json",
      result: "daemon stop",
      offline: { stopping: false, running: false },
      fields: {
        stopping: "是否已接受停止请求",
        running: "未连接到守护进程",
      } satisfies Record<keyof DaemonStopResult | "running", string>,
    },
  },
} as const satisfies Record<string, CommandSpec>;
