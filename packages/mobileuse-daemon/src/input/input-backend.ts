import type { DeviceKey, InputResult, Point } from "@mimichunterz/mobileuse-protocol";
import type { DiscoveredDevice } from "../discovery/device.ts";
import type { ConnectedApp } from "../session/registry.ts";
import type { InputScreen } from "./input-display.ts";
import type { ActiveInput, InputSubmission } from "./input-execution.ts";
import type { PreparedGesture } from "./input-gesture.ts";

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

export interface InputBackend<D extends DiscoveredDevice> {
  readonly platform: D["platform"];
  prepareKey?(
    device: D,
    key: DeviceKey,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
  ): Promise<SendKey>;
  quantize(point: Point): Point;
  screen(
    device: D,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readRegions: boolean,
    prepareAction?: PreparedGesture["action"],
  ): Promise<InputScreen>;
  /** Resolve on completed sending and release; report the transport actually used. */
  sendGesture(
    device: D,
    gesture: PreparedGesture,
    screen: InputScreen,
    options: GestureSubmission,
  ): Promise<InputResult["via"]>;
}
