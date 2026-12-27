import { isDeepStrictEqual } from "node:util";
import type { InputParams, Point, Rect } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";

export interface InputScreen {
  width: number;
  height: number;
  rotation: number;
  imeRegions?: Rect[];
  systemRegions?: Rect[];
}

export interface InputDisplay {
  quantize(point: Point): Point;
  screen(
    app: ConnectedApp | undefined,
    readRegions: boolean,
    action?: Exclude<InputParams["action"], "key">,
  ): Promise<InputScreen>;
}

export function pathPoint(
  point: Point,
  { width, height }: InputScreen,
  quantize: (p: Point) => Point,
) {
  const result = quantize(point);
  if ([point, result].some(({ x, y }) => !(x >= 0 && y >= 0 && x < width && y < height)))
    throw new RpcProtocolError("INVALID_ARGS", `Path outside ${width}x${height} display`);
  return result;
}

export function checkScreen(initial: InputScreen, current: InputScreen): void {
  if (
    initial.rotation !== current.rotation ||
    initial.width !== current.width ||
    initial.height !== current.height
  ) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Display changed. Refresh the snapshot or check coordinates again.",
    );
  }
}

const STABLE_REGIONS = [
  ["imeRegions", "Keyboard moved during input preparation"],
  ["systemRegions", "System bars moved during input preparation"],
] as const;

export function checkRegions(initial: InputScreen, current: InputScreen): void {
  for (const [key, message] of STABLE_REGIONS) {
    if (!isDeepStrictEqual(initial[key], current[key])) {
      throw new RpcProtocolError("UNSUPPORTED", message);
    }
  }
}
