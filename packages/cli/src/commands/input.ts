import {
  DaemonMethod,
  type GestureDirections,
  type InputErrorData,
  type InputParams,
  type InputResult,
  matchesInputError,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, snapshotTarget } from "../argv.ts";
import { type CallDaemon, RequestWrite, receiptTimeoutMs } from "../call-daemon.ts";

import { commands } from "../definitions/runtime.ts";

type Action = InputParams["action"];
const inputActions = new Set<string>(
  Object.values(commands)
    .filter(({ output }) => output.format === "input")
    .map(({ output }) => output.result),
);

export function isInputAction(action: string): action is Action {
  return inputActions.has(action);
}

function inputAction(args: CommandArgs<Action>) {
  const { path: action, operands, values } = args;
  switch (action) {
    case "key":
      return { action, key: operands[0] };
    case "tap":
      return { action, target: operands[0] };
    case "doubletap":
      return { action, target: operands[0], intervalMs: values.interval };
    case "longpress":
      return { action, target: operands[0], durationMs: values.duration };
    case "swipe": {
      const [start, end] = operands;
      const durationMs = values.duration;
      if (typeof end === "string")
        return {
          action,
          durationMs,
          target: start ?? ("center" as const),
          ...displacement(end, values.distance),
        };
      if (start.x === end.x && start.y === end.y)
        throw new RpcProtocolError("INVALID_ARGS", "Swipe endpoints must be distinct");
      return { action, durationMs, target: start, end };
    }
    case "drag": {
      const [target, end] = operands;
      const common = {
        action,
        target,
        holdMs: values.hold,
        durationMs: values.duration,
        pauseMs: values.pause,
      };
      if (typeof end === "string") return { ...common, ...displacement(end, values.distance) };
      if (
        "ref" in target
          ? "ref" in end && target.ref === end.ref
          : "x" in end && target.x === end.x && target.y === end.y
      )
        throw new RpcProtocolError("INVALID_ARGS", "Drag endpoints must be distinct");
      return { ...common, end };
    }
  }
}

function displacement(direction: (typeof GestureDirections)[number], distance: number | undefined) {
  return { direction, ...(distance !== undefined && { distance }) };
}

export function parseInput(args: CommandArgs<Action>, startedAt: number): InputParams {
  return {
    ...inputAction(args),
    format: args.values.format,
    deadlineMs: startedAt + args.timeoutMs,
    ...snapshotTarget(args),
  };
}

export function inputText(input: InputParams, result: InputResult): string {
  const target = (point: { ref: number } | { x: number; y: number } | "center") =>
    point === "center" ? "" : "ref" in point ? `@${point.ref}` : `${point.x},${point.y}`;
  const start = input.action === "key" ? input.key : target(input.target);
  const end = "direction" in input ? input.direction : "end" in input ? target(input.end) : "";
  const receipt = `${[input.action, start, end, result.delivery].filter(Boolean).join(" ")}\n`;
  const text = receipt + observationText(result.ui);
  if (!result.logs) return text;
  return `${text}${text.endsWith("\n") ? "" : "\n"}logs: ${JSON.stringify(result.logs)}\n`;
}

function observationText(ui: InputResult["ui"]): string {
  if (!ui) return "";
  if (ui.kind === "unavailable")
    return `ui: unavailable ${ui.code} ${JSON.stringify(ui.message)}\n`;
  if ("text" in ui) return ui.text;
  throw new RpcProtocolError("PROTOCOL_MISMATCH", "Expected text input observation");
}

export function inputNotSentFailure(error: RpcProtocolError): RpcProtocolError {
  return new RpcProtocolError(error.code, error.message, { delivery: "not_sent" });
}

export class InputRequest {
  private readonly write = new RequestWrite();
  private readonly unknown = { delivery: "unknown", release: "unknown" } satisfies InputErrorData;

  async send(
    callDaemon: CallDaemon,
    input: InputParams,
    onSent?: (receipt: InputErrorData) => void,
  ) {
    const remaining = input.deadlineMs - Date.now();
    if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
    return callDaemon(
      DaemonMethod.INPUT,
      input,
      receiptTimeoutMs(remaining),
      this.write.track(this.unknown, onSent),
    );
  }

  failure(error: RpcProtocolError, action: InputParams["action"]): RpcProtocolError {
    if (!this.write.written) return inputNotSentFailure(error);
    if (!(error instanceof RpcRemoteError)) {
      return new RpcProtocolError(error.code, error.message, this.unknown);
    }
    if (matchesInputError(action, error.data)) return error;
    return new RpcProtocolError(
      "PROTOCOL_MISMATCH",
      "Invalid mobileuse-daemon input error receipt",
      this.unknown,
    );
  }
}
