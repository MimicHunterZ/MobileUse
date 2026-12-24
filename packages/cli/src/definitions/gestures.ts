import type { InputResult } from "@mimichunterz/mobileuse-protocol";
import {
  type InputProtocol,
  inputConditions,
  inputFields,
  inputFormatOption,
  millisecondsOption,
} from "./input.ts";
import { targetOptions } from "./options.ts";
import { coordinate, inputTarget } from "./targets.ts";
import type { CommandSpec, Option } from "./types.ts";

export const distanceOption = {
  name: "distance",
  kind: "value",
  description: "仅按方向移动时可用",
  value: {
    syntax: "fraction|px",
    description: "大于 0 且小于 1 的小数表示比例，四舍五入到整像素。正整数表示像素",
    parse(raw: string) {
      const distance = Number(raw);
      if (/^\d+$/.test(raw) && Number.isSafeInteger(distance) && distance > 0) return distance;
      return /^0?\.\d+$/.test(raw) && distance > 0 && distance < 1 ? distance : undefined;
    },
  },
  runtimeDefault: "半屏，最多到屏幕边缘",
} as const satisfies Option;

const motionFields = {
  ...inputFields,
  point: ["必有", "起点的全屏物理像素坐标"],
  end: ["必有", "终点的全屏物理像素坐标"],
  target: ["以引用指定起点时", "起点引用"],
} as const satisfies Record<
  keyof Extract<InputResult, { target: string }>,
  readonly [string, string]
>;

const dragFields = {
  ...motionFields,
  endTarget: ["以引用指定终点时", "终点引用"],
} as const satisfies Record<
  keyof Extract<InputResult, { endTarget: string }>,
  readonly [string, string]
>;

export function gestureDirection(protocol: InputProtocol) {
  return {
    syntax: protocol.GestureDirections.join("|"),
    description: "手指移动方向，仅在按方向移动时指定",
    parse: (raw: string) => protocol.GestureDirections.find((value) => value === raw),
  };
}

export function gestureCommands(protocol: InputProtocol) {
  const direction = gestureDirection(protocol);
  const start = { ...inputTarget, label: "起点" };
  const endpoint = { ...coordinate, label: "起点和终点" };
  const inputOptions = [...targetOptions, inputFormatOption(protocol)] as const;
  const bounds = "显式距离无法满足、坐标越界或设备取整后两点重合时返回 INVALID_ARGS，不发送输入。";
  return {
    swipe: {
      summary: "按方向或两个坐标直线滑动，用于滚动页面或列表。",
      options: [
        millisecondsOption("duration", protocol.GestureDurationSchema, 300, "移动时长"),
        ...inputOptions,
      ],
      usages: [
        {
          args: [{ ...start, syntax: "@ref|x,y", optional: true }, direction],
          options: [
            {
              ...distanceOption,
              runtimeDefault: "半屏，最多到屏幕边缘。按引用时为节点连续可用范围的一半",
            },
          ],
        },
        {
          args: [endpoint, endpoint],
          options: [],
        },
      ],
      conditions: inputConditions,
      constraints: [
        "按方向滑动时省略起点则从屏幕中心开始。指定终点时只能使用两个不同的全屏坐标，不能传 --distance。",
        "距离比例按屏幕对应轴长计算。按引用滑动时改用节点沿该方向的最长连续可用像素数。",
        bounds,
      ],
      output: { format: "input", result: "swipe", fields: motionFields },
    },
    drag: {
      summary: "按住目标，沿直线拖至另一目标或按方向移动。",
      options: [
        millisecondsOption("hold", protocol.GestureDelaySchema, 0, "按下后在起点停留的时间"),
        millisecondsOption("duration", protocol.GestureDurationSchema, 300, "移动时长"),
        millisecondsOption("pause", protocol.GestureDelaySchema, 0, "到达终点后、抬起前停留的时间"),
        ...inputOptions,
      ],
      usages: [
        {
          args: [
            start,
            {
              ...inputTarget,
              label: "终点",
              description: "指定终点时使用，目标类型与起点相同，可混用引用与坐标",
            },
          ],
          options: [],
        },
        { args: [start, direction], options: [distanceOption] },
      ],
      conditions: inputConditions,
      constraints: [
        "起点必填。第二个参数选终点或方向。明确指定终点时，两端必须不同，不能传 --distance。",
        "距离比例按屏幕对应轴长计算，即使按引用指定起点也可以拖出节点。",
        bounds,
      ],
      output: { format: "input", result: "drag", fields: dragFields },
    },
  } as const satisfies Record<string, CommandSpec>;
}
