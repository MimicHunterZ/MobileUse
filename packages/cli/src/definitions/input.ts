import type { DeviceKey, InputResult } from "@mimichunterz/mobileuse-protocol";
import type { Option } from "./types.ts";

type MillisecondRange = { minimum?: number; maximum?: number };

export type InputProtocol = Pick<
  typeof import("@mimichunterz/mobileuse-protocol"),
  "DEFAULT_INPUT_FORMAT" | "InputFormats" | "GestureDirections"
> & {
  DeviceKeySchema: { anyOf: readonly { const: DeviceKey }[] };
  GestureDurationSchema: MillisecondRange;
  GestureDelaySchema: MillisecondRange;
};

export function millisecondsOption<const Name extends string>(
  name: Name,
  { minimum, maximum }: MillisecondRange,
  defaultValue: number,
  description: string,
) {
  if (minimum === undefined || maximum === undefined)
    throw new Error(`Missing range for --${name}`);
  return {
    name,
    kind: "value",
    default: String(defaultValue),
    description,
    value: {
      syntax: "MS",
      unit: "ms",
      description: `${minimum} 至 ${maximum} 毫秒，无单位后缀的十进制整数`,
      parse(raw: string) {
        const value = Number(raw);
        return /^\d+$/.test(raw) && value >= minimum && value <= maximum ? value : undefined;
      },
    },
  } as const satisfies Option;
}

export function deviceKey(protocol: InputProtocol) {
  const keys = protocol.DeviceKeySchema.anyOf.map((item) => item.const);
  return {
    syntax: `<${keys.join("|")}>`,
    description: "单个大写键名",
    parse: (raw: string) => keys.find((key) => key === raw),
  };
}

export function inputFormatOption(protocol: InputProtocol) {
  const formats = protocol.InputFormats;
  return {
    name: "format",
    kind: "value",
    default: protocol.DEFAULT_INPUT_FORMAT,
    value: {
      syntax: formats.join("|"),
      description: "text 显示紧凑文本，json 返回完整回执",
      parse: (raw: string) => formats.find((format) => format === raw),
    },
    description: "选择成功时的输出格式",
  } as const satisfies Option;
}

export const inputConditions = [
  "必须持有设备锁。按引用操作或通过 --app、MUSE_APP 限定应用时，需唯一匹配已连接的前台应用。Android 还会检查焦点窗口归属。",
  "仅用坐标且未限定应用时直接操作设备，无需 SDK 连接或快照。",
] as const;

export const inputFields = {
  deviceId: ["必有", "目标设备标识"],
  via: ["必有", "设备输入后端"],
  delivery: ["必有", "设备后端已完成发送"],
  ui: ["绑定应用且支持采集时", "操作后的界面或采集错误，见入口的输入结果说明"],
} as const satisfies Record<keyof InputResult, readonly [string, string]>;

export const pressFields = {
  ...inputFields,
  point: ["必有", "实际落点的全屏物理像素坐标"],
  target: ["按引用操作时", "目标控件的节点引用"],
} as const satisfies Record<
  Exclude<keyof Extract<InputResult, { target: string }>, "end">,
  readonly [string, string]
>;

export const keyFields = {
  ...inputFields,
  key: ["必有", "已发送的按键"],
} as const satisfies Record<
  keyof Extract<InputResult, { key: DeviceKey }>,
  readonly [string, string]
>;
