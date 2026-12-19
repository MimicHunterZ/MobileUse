import type { InputParams, Point } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { InputScreen } from "./input-backend.ts";
import { swipePath } from "./swipe.ts";
import { selectTapPoint } from "./tap-point.ts";
import type { TargetGeometry } from "./target-resolver.ts";

/** Screen px after device quantization. Each gesture has just its own timing and geometry. */
export type PreparedGesture =
  | { action: "tap"; point: Point; durationMs?: never; end?: never }
  | { action: "doubletap"; point: Point; intervalMs: number; durationMs?: never; end?: never }
  | { action: "longpress"; point: Point; durationMs: number; end?: never }
  | { action: "swipe"; point: Point; end: Point; durationMs: number };

export function prepareGesture(
  params: Exclude<InputParams, { action: "key" }>,
  screen: InputScreen,
  geometry: TargetGeometry | undefined,
  quantize: (point: Point) => Point,
): PreparedGesture {
  if (params.action === "swipe") {
    return {
      action: params.action,
      ...swipePath(params, screen, geometry, quantize),
      durationMs: params.durationMs,
    };
  }
  let point: Point;
  if (geometry) {
    point = selectTapPoint(geometry, screen, quantize);
  } else {
    if ("ref" in params.target) throw new RpcProtocolError("STALE_REF", "Missing target binding");
    point = quantize(params.target);
  }
  switch (params.action) {
    case "tap":
      return { action: params.action, point };
    case "doubletap":
      return { action: params.action, point, intervalMs: params.intervalMs };
    case "longpress":
      return { action: params.action, point, durationMs: params.durationMs };
  }
}
