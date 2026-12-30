import type { InputResult } from "@mimichunterz/mobileuse-protocol";
import {
  type InputProtocol,
  inputConditions,
  inputFields,
  inputFormatOption,
  millisecondsOption,
} from "./input.ts";
import { targetOptions } from "./options.ts";
import { coordinate, inputTarget, nodeRef } from "./targets.ts";
import { type CommandSpec, choice, type Option } from "./types.ts";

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

const trackFields = {
  ...inputFields,
  action: ["必有", "自定义轨迹输入"],
  target: ["按引用操作时", "整组轨迹共用的节点引用"],
  release: ["必有", "后端已确认所有触点释放"],
  plannedDurationMs: ["必有", "所有轨迹末点时间的最大值，单位为毫秒"],
  actualDurationMs: ["必有", "后端从时间轴起点到最后一次释放的实测毫秒数，含组间等待和调度延迟"],
} as const satisfies Record<
  keyof Extract<InputResult, { action: "gesture" }>,
  readonly [string, string]
>;

const tracks = {
  syntax: "<tracks>",
  description: "整组轨迹的 JSON 数组，省略时从标准输入读取",
  parse(raw: string): unknown {
    try {
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  },
};

function gestureDirection(protocol: InputProtocol) {
  return choice(protocol.GestureDirections, "手指移动方向，仅在按方向移动时指定");
}

export function gestureCommands(protocol: InputProtocol) {
  const direction = gestureDirection(protocol);
  const start = { ...inputTarget, label: "起点" };
  const endpoint = { ...coordinate, label: "起点和终点" };
  const inputOptions = [...targetOptions, inputFormatOption(protocol)] as const;
  const reference = { ...nodeRef, optional: true } as const;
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
    gesture: {
      summary: "在同一时间轴上执行单指或多指轨迹，用于缩放、旋转和自定义路径。",
      options: [
        {
          name: "end",
          kind: "value",
          default: "up",
          value: choice(
            protocol.GestureEndActions,
            "up 正常抬起，cancel 在最后时刻取消所有仍按下的触点",
          ),
          description: "整组轨迹的结束方式，cancel 支持 Android 和使用 DTUHID 的 iOS 模拟器",
        },
        ...inputOptions,
      ],
      usages: [
        { args: [reference, tracks], options: [] },
        { args: [reference], options: [], note: "stdin" },
      ],
      conditions: inputConditions,
      constraints: [
        "至少一条轨迹，每条为至少两个 [timeMs, x, y] 组成的数组。三个分量均为有限数。同一轨迹的时间从非负毫秒数开始，严格递增。",
        "时间相对整组起点。首点按下，默认在末点抬起，按时间线性插值，相邻坐标相同表示停留。不同轨迹可错峰开始和结束。",
        "默认使用全屏物理像素。指定引用时按节点当前完整边界换算整组坐标，允许超出节点。任一点超出屏幕都返回 INVALID_ARGS，整组不发送。",
        "Android 最多同时接触 16 指。iOS 模拟器按传输能力检查，DTUHID 当前支持同时接触 5 指。设备不支持整组轨迹时返回 UNSUPPORTED。",
        "后端按序提交关键点，调度延迟会顺延后续轨迹。读取、排队、定位、执行与回执共用 --timeout。",
      ],
      output: { format: "input", result: "gesture", fields: trackFields },
    },
  } as const satisfies Record<string, CommandSpec>;
}
