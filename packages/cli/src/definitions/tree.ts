import type { TreeFormat, TreeGetJsonResult } from "@mimichunterz/mobileuse-protocol";
import { targetOptions } from "./options.ts";
import { nodeRef } from "./targets.ts";
import type { CommandSpec, Option } from "./types.ts";

export interface TreeProtocol {
  DEFAULT_TREE_FORMAT: TreeFormat;
  TreeFormatSchema: { anyOf: readonly { const: TreeFormat }[] };
}

export const depthOption = {
  name: "depth",
  kind: "value",
  description: "限制展示层数",
  value: {
    syntax: "N",
    description: "十进制正整数，窗口根或指定的子树根为第 1 层",
    parse(raw: string) {
      const value = Number(raw);
      return /^\d+$/.test(raw) && Number.isInteger(value) && value > 0 ? value : undefined;
    },
  },
} as const satisfies Option;

export function treeFormatOption(protocol: TreeProtocol) {
  const formats = protocol.TreeFormatSchema.anyOf.map((option) => option.const);
  return {
    name: "format",
    kind: "value",
    default: protocol.DEFAULT_TREE_FORMAT,
    description: "选择成功时的输出格式",
    value: {
      syntax: formats.join("|"),
      description: "text 显示紧凑文本，yaml 输出裸 YAML 1.2，json 返回 JSON 信封",
      parse: (raw: string) => formats.find((format) => format === raw),
    },
  } as const satisfies Option;
}

export const captureConditions = ["持有设备锁，选定已连接的前台应用。应用需支持界面采集。"];

export function treeCommand(protocol: TreeProtocol) {
  return {
    summary: "采集当前界面，查看全局层级或展开指定的控件、页面。",
    options: [
      ...targetOptions,
      { name: "full", kind: "flag", description: "保留原始层级，仍遵守 --depth 的展示限制" },
      depthOption,
      treeFormatOption(protocol),
    ],
    usages: [{ args: [{ ...nodeRef, optional: true }], options: [] }],
    conditions: captureConditions,
    constraints: ["省略引用时展示全局界面。指定引用时仅展示当前子树，页面引用按该页的根节点展开。"],
    output: {
      format: "tree",
      result: "tree",
      fields: {
        snapshotId: "本次采集的快照标识",
        snapshotPath: "本次冻结快照的完整 JSON 文件路径",
        screen: "屏幕尺寸、比例与方向，尺寸和节点坐标均为全屏物理像素",
        pages: "全局查询时的页面层级，局部展开时省略",
        tree: "按本次范围、压缩和深度选取的节点",
        counters: "按 @编号 索引的非零折叠和省略计数",
        truncated:
          "协议中的采集截断标记。当前采集不完整时命令失败，展示限深用 counters 中的 deeper 表示",
      } satisfies Record<keyof TreeGetJsonResult, string>,
    },
  } as const satisfies CommandSpec;
}
