import type { FindMatch, FindResult, LocateResult } from "@mimichunterz/mobileuse-protocol";
import { environmentCommands } from "./environment.ts";
import { type EvalProtocol, evalCommand } from "./eval.ts";
import { gestureCommands } from "./gestures.ts";
import { type InputProtocol, inputConditions, inputFormatOption, pressFields } from "./input.ts";
import { targetOptions } from "./options.ts";
import { inputTarget, nodeRef } from "./targets.ts";
import { captureConditions, type TreeProtocol, treeCommand } from "./tree.ts";
import type { CommandSpec } from "./types.ts";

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

export function createCommands(protocol: InputProtocol & TreeProtocol & EvalProtocol) {
  const inputOptions = [...targetOptions, inputFormatOption(protocol)] as const;
  return {
    ...environmentCommands,
    tree: treeCommand(protocol),
    ...queryCommands,
    eval: evalCommand(protocol),
    ...gestureCommands(protocol),
    tap: {
      summary: "按控件引用或全屏坐标点击一次。",
      options: inputOptions,
      usages: [{ args: [inputTarget], options: [] }],
      conditions: inputConditions,
      constraints: ["只接受一个目标。按引用点击时须使用控件引用，页面引用不可点击。"],
      output: { format: "input", result: "tap", fields: pressFields },
    },
  } as const satisfies Record<string, CommandSpec>;
}
