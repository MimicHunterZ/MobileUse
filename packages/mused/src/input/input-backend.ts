import type {
  DeviceKey,
  InputResult,
  Platform,
  Point,
  Rect,
} from "@mimichunterz/mobileuse-protocol";
import type { DiscoveredDevice } from "../discovery/device.ts";
import type { ConnectedApp } from "../session/registry.ts";
import type { InputSubmission } from "./input-execution.ts";
import type { PreparedGesture } from "./input-gesture.ts";

export interface InputScreen {
  width: number;
  height: number;
  rotation: number;
  imeRegions?: Rect[];
  systemRegions?: Rect[];
}

export type SendKey = (options: InputSubmission) => Promise<InputResult["via"]>;

export interface InputBackend {
  readonly platform: Platform;
  prepareKey?(
    device: DiscoveredDevice,
    key: DeviceKey,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
  ): Promise<SendKey>;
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
