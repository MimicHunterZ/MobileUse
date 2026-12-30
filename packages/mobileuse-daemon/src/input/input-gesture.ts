import type { InputParams, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { InputScreen } from "./input-display.ts";
import { swipePath } from "./swipe.ts";
import { selectTapPoint } from "./tap-point.ts";
import type { TargetGeometry } from "./target-resolver.ts";
import { type PreparedTracks, prepareTracks } from "./tracks.ts";

/** Screen px after device quantization. Each gesture has just its own timing and geometry. */
export type PreparedGesture = PointGesture | PreparedTracks;

export type PointGesture =
  | { action: "tap"; point: Point; durationMs?: never; end?: never }
  | { action: "doubletap"; point: Point; intervalMs: number; durationMs?: never; end?: never }
  | { action: "longpress"; point: Point; durationMs: number; end?: never }
  | {
      action: "drag";
      point: Point;
      end: Point;
      holdMs: number;
      durationMs: number;
      pauseMs: number;
    }
  | { action: "swipe"; point: Point; end: Point; durationMs: number };

export function prepareGesture(
  params: Exclude<InputParams, { action: "key" | "type" | "fill" }>,
  screen: InputScreen,
  geometry: { start?: TargetGeometry; end?: TargetGeometry },
  quantize: (point: Point) => Point,
): PreparedGesture {
  if (params.action === "gesture") return prepareTracks(params, screen, geometry.start, quantize);
  if (params.action === "swipe") {
    return {
      action: params.action,
      ...swipePath(params, screen, geometry.start, quantize),
      durationMs: params.durationMs,
    };
  }
  const locate = (target: Point | { ref: number }, binding: TargetGeometry | undefined) => {
    if ("x" in target) return target;
    if (!binding) throw new RpcProtocolError("STALE_REF", "Missing target binding");
    return selectTapPoint(binding, screen, quantize);
  };
  const start = locate(params.target, geometry.start);
  if (params.action === "drag") {
    const { holdMs, durationMs, pauseMs } = params;
    const path =
      "end" in params
        ? { target: start, end: locate(params.end, geometry.end) }
        : { ...params, target: start };
    return {
      action: params.action,
      holdMs,
      durationMs,
      pauseMs,
      ...swipePath(path, screen, undefined, quantize),
    };
  }
  const point = geometry.start ? start : quantize(start);
  switch (params.action) {
    case "tap":
      return { action: params.action, point };
    case "doubletap":
      return { action: params.action, point, intervalMs: params.intervalMs };
    case "longpress":
      return { action: params.action, point, durationMs: params.durationMs };
  }
}
