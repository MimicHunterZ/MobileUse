import type { ValueType } from "./types.ts";

export const nodeRef = {
  syntax: "@ref",
  description: `当前 SDK 会话中的节点引用，@ 后接 1 至 ${Number.MAX_SAFE_INTEGER} 的十进制整数`,
  parse(raw: string) {
    if (!/^@\d+$/.test(raw)) return undefined;
    const id = Number(raw.slice(1));
    return Number.isSafeInteger(id) && id > 0 ? id : undefined;
  },
} as const satisfies ValueType;

export const coordinate = {
  syntax: "x,y",
  description:
    "当前方向下的全屏物理像素坐标，原点为左上角。x 和 y 为非负整数或小数，分别小于屏幕宽度和高度",
  parse(raw: string) {
    const match = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(raw);
    const x = Number(match?.[1]);
    const y = Number(match?.[2]);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : undefined;
  },
} as const satisfies ValueType;

export const inputTarget = {
  syntax: `<${nodeRef.syntax}|${coordinate.syntax}>`,
  description: `${nodeRef.description}。也可使用${coordinate.description}。`,
  parse(raw: string) {
    if (!raw.startsWith("@")) return coordinate.parse(raw);
    const ref = nodeRef.parse(raw);
    return ref === undefined ? undefined : { ref };
  },
} as const satisfies ValueType;
