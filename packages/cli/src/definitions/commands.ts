import type { FindMatch, FindResult, LocateResult } from "@mimichunterz/mobileuse-protocol";
import { environmentCommands } from "./environment.ts";
import { type EvalProtocol, evalCommand } from "./eval.ts";
import { gestureCommands } from "./gestures.ts";
import {
  deviceKey,
  type InputProtocol,
  inputConditions,
  inputFormatOption,
  keyFields,
  millisecondsOption,
  pressFields,
  textFields,
} from "./input.ts";
import { type LogsProtocol, logsCommand } from "./logs.ts";
import { targetOptions } from "./options.ts";
import { runCommand } from "./run.ts";
import { inputTarget, nodeRef } from "./targets.ts";
import { captureConditions, type TreeProtocol, treeCommand } from "./tree.ts";
import { type CommandSpec, choice } from "./types.ts";

const queryCommands = {
  find: {
    summary: "在当前界面的完整树中搜索控件。",
    options: [
      ...targetOptions,
      {
        name: "class",
        kind: "value",
        value: { syntax: "C", minLength: 1, description: "简短或完整类名" },
        description: "类名全等",
      },
      {
        name: "id",
        kind: "value",
        value: { syntax: "ID", minLength: 1, description: "控件标识" },
        description: "与 testId 全等",
      },
      { name: "exact", kind: "flag", description: "文本改为区分大小写的全等匹配" },
    ],
    usages: [
      {
        args: [
          {
            syntax: "text",
            minLength: 1,
            optional: true,
            description: "默认在 text、hint、label、value 任一字段中匹配子串，忽略大小写",
          },
        ],
        options: [],
      },
    ],
    conditions: captureConditions,
    output: {
      format: "json",
      result: "find",
      fields: {
        snapshotPath: "本次冻结快照的完整 JSON 文件路径",
        snapshotId: "本次采集的快照标识",
        matches: "全部匹配，未命中时为空数组",
        "matches[].ref": "当前 SDK 会话中的节点引用",
        "matches[].className": "简短类名",
        "matches[].text": "控件文本",
        "matches[].hint": "提示文本",
        "matches[].label": "辅助功能标签",
        "matches[].value": "控件值",
        "matches[].testId": "控件标识",
        "matches[].disabled": "仅禁用时返回 true",
        "matches[].actions": "控件声明的动作",
        "matches[].visibility": "正常可见时省略，例如视口下方标记为 offscreen(below)",
        "matches[].parent": "存在父节点时返回其引用",
      } satisfies Record<keyof FindResult | `matches[].${keyof FindMatch}`, string>,
    },
    constraints: [
      "文本、--class 和 --id 至少提供一项，多个条件须同时满足。",
      "--exact 只改变文本匹配方式，单独使用无法构成搜索条件。",
    ],
  },
  locate: {
    summary: "按引用查询控件的创建调用、资源声明或创建栈。",
    options: targetOptions,
    usages: [{ args: [nodeRef], options: [] }],
    conditions: ["持有设备锁，选定已连接的前台应用。应用需支持源码定位。"],
    constraints: [
      "指定一个来自当前 SDK 会话的引用。查询时复核原目标，不发布新快照或更新差异基线。",
    ],
    output: {
      format: "json",
      result: "locate",
      fields: {
        ref: "本次查询的节点引用",
        location: "按 kind 区分来源。缺少证据时返回 unavailable 和原因",
      } satisfies Record<keyof LocateResult, string>,
    },
  },
} as const satisfies Record<string, CommandSpec>;

export function createCommands(
  protocol: InputProtocol & TreeProtocol & EvalProtocol & LogsProtocol,
) {
  const inputOptions = [...targetOptions, inputFormatOption(protocol)] as const;
  const edit = {
    options: inputOptions,
    conditions: [
      "必须持有设备锁，唯一匹配接入支持编辑输入的 Android 或 iOS 模拟器 Debug SDK 的前台应用，且有聚焦的可编辑输入框。",
    ],
    constraints: [
      "仅接收一段文本。单个 @12 按字面输入，不接受引用加文本的形式。正文以连字符开头时，将选项写在 -- 之前，正文写在其后。",
      "每次操作使用当前焦点，不自动点击或触发编辑器动作。",
    ],
  } as const;
  const press = {
    usages: [{ args: [inputTarget], options: [] }],
    conditions: inputConditions,
    constraints: ["只接受一个目标。按引用操作时须使用控件引用，页面引用不可用。"],
  } as const;
  return {
    ...environmentCommands,
    tree: treeCommand(protocol),
    ...queryCommands,
    eval: evalCommand(protocol),
    logs: logsCommand(protocol),
    run: runCommand,
    ...gestureCommands(protocol),
    tap: {
      summary: "按控件引用或全屏坐标点击一次。",
      options: inputOptions,
      ...press,
      output: { format: "input", result: "tap", fields: pressFields },
    },
    doubletap: {
      summary: "在同一位置连续点击两次。",
      ...press,
      options: [
        millisecondsOption(
          "interval",
          protocol.GestureDurationSchema,
          100,
          "第一次抬起到第二次按下的目标间隔",
        ),
        ...inputOptions,
      ],
      output: { format: "input", result: "doubletap", fields: pressFields },
    },
    longpress: {
      summary: "按住控件或全屏坐标，在原处抬起。",
      ...press,
      options: [
        millisecondsOption(
          "duration",
          protocol.GestureDurationSchema,
          1000,
          "从按下开始的按压时长",
        ),
        ...inputOptions,
      ],
      output: { format: "input", result: "longpress", fields: pressFields },
    },
    type: {
      summary: "在当前输入框的光标处插入文字，或替换选区。",
      ...edit,
      usages: [
        {
          args: [{ syntax: "<text>", description: "非空文本，保留空白和换行" }],
          note: "Debug SDK",
          options: [],
        },
      ],
      output: { format: "input", result: "type", fields: textFields },
    },
    fill: {
      summary: "替换当前输入框的全部内容，传空串可清空。",
      ...edit,
      usages: [
        {
          args: [{ syntax: "<text>", minLength: 0, description: '新全文。清空时显式传 ""' }],
          note: "Debug SDK",
          options: [],
        },
      ],
      output: { format: "input", result: "fill", fields: textFields },
    },
    key: {
      summary: "发送一次设备按键，或触发当前编辑器声明的动作。",
      options: inputOptions,
      usages: [
        {
          args: [deviceKey(protocol)],
          note: "BACK Android only, DELETE is backspace",
          options: [],
        },
        {
          args: [choice(["action"] as const, "触发当前编辑器声明的动作，例如搜索或下一项")],
          note: "Debug SDK",
          options: [],
        },
      ],
      conditions: [
        "必须持有设备锁。通过 --app 或 MOBILEUSE_APP 限定应用时，需唯一匹配已连接的前台应用。Android 还会检查焦点窗口归属。",
        "未限定应用的设备按键直接操作设备，无需 SDK，只返回设备回执。",
        "action 始终需要唯一匹配接入支持编辑输入的 Android 或 iOS 模拟器 Debug SDK 的前台应用，且有聚焦的可编辑输入框。",
      ],
      constraints: ["只接受一个设备键名或 action，不接受节点引用、坐标或手势参数。"],
      output: { format: "input", result: "key", fields: keyFields },
    },
  } as const satisfies {
    [Path in CommandSpec["output"]["result"]]: CommandSpec & { output: { result: Path } };
  };
}
