import type { InputResult, Platform, Point, Rect } from "@mimichunterz/mobileuse-protocol";
import type { DiscoveredDevice } from "./adb-backend.ts";
import type { InputSubmission } from "./input-execution.ts";
import type { PreparedGesture } from "./input-gesture.ts";
import type { ConnectedApp } from "./registry.ts";

export interface InputScreen {
  width: number;
  height: number;
  rotation: number;
  imeRegions?: Rect[];
  systemRegions?: Rect[];
}

export interface InputBackend {
  readonly platform: Platform;
  quantize(point: Point): Point;
  screen(
    device: DiscoveredDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
    prepareAction?: PreparedGesture["action"],
  ): Promise<InputScreen>;
  /** Resolve on completed sending and release; report the transport actually used. */
  sendGesture(
    device: DiscoveredDevice,
    gesture: PreparedGesture,
    screen: InputScreen,
    options: InputSubmission,
  ): Promise<InputResult["via"]>;
}
