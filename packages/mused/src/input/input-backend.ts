import type {
  DeviceKey,
  InputResult,
  Platform,
  Point,
  Rect,
} from "@mimichunterz/mobileuse-protocol";
import type { DiscoveredDevice } from "../discovery/device.ts";
import type { ConnectedApp } from "../session/registry.ts";
import type { ActiveInput, InputSubmission } from "./input-execution.ts";
import type { PreparedGesture } from "./input-gesture.ts";

export interface InputScreen {
  width: number;
  height: number;
  rotation: number;
  imeRegions?: Rect[];
  systemRegions?: Rect[];
}

export interface GestureSubmission extends InputSubmission {
  revalidate(): Promise<void>;
}

export type SendKey = (options: InputSubmission) => Promise<InputResult["via"]>;

export interface InputExchange {
  receive(line: string): "progress" | "continue" | "terminal";
}

export type StartExchange = (input: ActiveInput) => InputExchange;

export function receiveInputLine(
  exchange: InputExchange,
  line: string,
  stdin: NodeJS.WritableStream,
): boolean {
  const reply = exchange.receive(line);
  if (reply === "continue") stdin.write("continue\n");
  return reply === "terminal";
}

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
    options: GestureSubmission,
  ): Promise<InputResult["via"]>;
}
