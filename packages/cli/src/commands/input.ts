import {
  DaemonMethod,
  type InputErrorData,
  type InputParams,
  type InputResult,
  matchesInputError,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, type ParsedArgs, type ParsedFlags, parseValue } from "../argv.ts";
import { type CallDaemon, receiptTimeoutMs } from "../call-daemon.ts";

import { distanceOption } from "../definitions/gestures.ts";
import { commands, direction, inputFormat, key } from "../definitions/runtime.ts";
import { coordinate, inputTarget } from "../definitions/targets.ts";

const inputParsers = {
  key: ({ positionals }: ParsedArgs) => ({
    action: "key",
    key: parseValue(key, positionals[1]),
  }),
  tap: ({ positionals }: ParsedArgs) => ({
    action: "tap",
    target: parseValue(inputTarget, positionals[1]),
  }),
  doubletap: ({ positionals, flags }: ParsedArgs) => ({
    action: "doubletap",
    target: parseValue(inputTarget, positionals[1]),
    intervalMs: gestureTime(commands.doubletap, flags, "interval"),
  }),
  longpress: ({ positionals, flags }: ParsedArgs) => ({
    action: "longpress",
    target: parseValue(inputTarget, positionals[1]),
    durationMs: gestureTime(commands.longpress, flags, "duration"),
  }),
  swipe: ({ positionals, flags }: ParsedArgs) => swipeArgs(positionals, flags),
  drag: ({ positionals, flags }: ParsedArgs) => {
    const [, from, to] = positionals;
    const target = parseValue(inputTarget, from);
    const common = {
      action: "drag",
      target,
      holdMs: gestureTime(commands.drag, flags, "hold"),
      durationMs: gestureTime(commands.drag, flags, "duration"),
      pauseMs: gestureTime(commands.drag, flags, "pause"),
    } as const;
    const path = displacement(to, flags);
    if (path) return { ...common, ...path };
    const end = parseValue(inputTarget, to);
    if (
      "ref" in target
        ? "ref" in end && target.ref === end.ref
        : "x" in end && target.x === end.x && target.y === end.y
    )
      throw new RpcProtocolError("INVALID_ARGS", "Drag endpoints must be distinct");
    return { ...common, end };
  },
} satisfies { [Action in InputParams["action"]]: (args: ParsedArgs) => { action: Action } };

export function isInputAction(action: string | undefined): action is keyof typeof inputParsers {
  return action !== undefined && Object.hasOwn(inputParsers, action);
}

export function parseInput(
  action: keyof typeof inputParsers,
  args: CommandArgs,
  startedAt: number,
): InputParams {
  const { flags, lock, device, app, timeoutMs } = args;
  const format = parseValue(inputFormat.value, flags.values.format);
  return {
    ...inputParsers[action](args),
    format,
    deadlineMs: startedAt + timeoutMs,
    ...(lock !== undefined && { lock }),
    ...(device !== undefined && { device }),
    ...(app !== undefined && { app }),
  };
}

export function inputText(input: InputParams, result: InputResult): string {
  const target = (point: { ref: number } | { x: number; y: number } | "center") =>
    point === "center" ? "" : "ref" in point ? `@${point.ref}` : `${point.x},${point.y}`;
  const start = input.action === "key" ? input.key : target(input.target);
  const end = "direction" in input ? input.direction : "end" in input ? target(input.end) : "";
  const receipt = `${[input.action, start, end, result.delivery].filter(Boolean).join(" ")}\n`;
  const { ui } = result;
  if (!ui) return receipt;
  if (ui.kind === "unavailable")
    return `${receipt}ui: unavailable ${ui.code} ${JSON.stringify(ui.message)}\n`;
  if ("text" in ui) return receipt + ui.text;
  throw new RpcProtocolError("PROTOCOL_MISMATCH", "Expected text input observation");
}

export function inputNotSentFailure(error: RpcProtocolError): RpcProtocolError {
  return new RpcProtocolError(error.code, error.message, { delivery: "not_sent" });
}

export class InputRequest {
  private written = false;

  async send(callDaemon: CallDaemon, input: InputParams) {
    const remaining = input.deadlineMs - Date.now();
    if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
    return callDaemon(DaemonMethod.INPUT, input, receiptTimeoutMs(remaining), () => {
      this.written = true;
    });
  }

  failure(error: RpcProtocolError, action: InputParams["action"]): RpcProtocolError {
    if (!this.written) return inputNotSentFailure(error);
    const unknown = { delivery: "unknown", release: "unknown" } satisfies InputErrorData;
    if (!(error instanceof RpcRemoteError)) {
      return new RpcProtocolError(error.code, error.message, unknown);
    }
    if (matchesInputError(action, error.data)) return error;
    return new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid mused input error receipt", unknown);
  }
}

function gestureTime(
  command: (typeof commands)["drag" | "swipe" | "doubletap" | "longpress"],
  flags: ParsedFlags,
  name: "duration" | "hold" | "pause" | "interval",
) {
  for (const option of command.options) {
    if (option.name === name) return parseValue(option.value, flags.values[name]);
  }
  throw new Error(`Missing gesture option --${name}`);
}

function swipeArgs(args: readonly string[], flags: ParsedFlags) {
  const common = {
    action: "swipe",
    durationMs: gestureTime(commands.swipe, flags, "duration"),
  } as const;
  const path = displacement(args.at(-1), flags);
  if (path) {
    const target = args.length === 3 ? parseValue(inputTarget, args[1]) : "center";
    return { ...common, target, ...path } as const;
  }
  const target = parseValue(coordinate, args[1]);
  const end = parseValue(coordinate, args[2]);
  if (target.x === end.x && target.y === end.y)
    throw new RpcProtocolError("INVALID_ARGS", "Swipe endpoints must be distinct");
  return { ...common, target, end };
}

function displacement(raw: string | undefined, flags: ParsedFlags) {
  if (raw === undefined) return undefined;
  const value = direction.parse(raw);
  if (value === undefined) return undefined;
  const distance = flags.values.distance;
  return {
    direction: value,
    ...(distance !== undefined && { distance: parseValue(distanceOption.value, distance) }),
  };
}
