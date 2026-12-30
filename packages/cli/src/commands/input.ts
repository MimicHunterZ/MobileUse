import { text } from "node:stream/consumers";
import {
  checkSchema,
  type GestureDirections,
  GestureTracksSchema,
  gestureDurationMs,
  type InputParams,
  type InputResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, scriptArgs } from "../argv.ts";
import { commands } from "../definitions/runtime.ts";
import { nodeRef } from "../definitions/targets.ts";

type Action = InputParams["action"];
const inputActions = new Set<string>(
  Object.values(commands)
    .filter(({ output }) => output.format === "input")
    .map(({ output }) => output.result),
);

export function isInputAction(action: string): action is Action {
  return inputActions.has(action);
}

function inputAction(args: CommandArgs<Exclude<Action, "gesture">>) {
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

export function scriptGestureArgs(
  options: Record<string, unknown>,
  defaults: CommandArgs<"run">["values"],
): CommandArgs<"gesture"> {
  const { target, tracks, ...flags } = options;
  const operands: string[] = [];
  if ("target" in options) {
    if (typeof target !== "string" || nodeRef.parse(target) === undefined)
      throw new RpcProtocolError("INVALID_ARGS", "Expected a gesture target @ref");
    operands.push(target);
  }
  if (!Array.isArray(tracks))
    throw new RpcProtocolError("INVALID_ARGS", "Expected a gesture tracks array");
  const args = scriptArgs("gesture", operands, flags, defaults);
  if (args.path !== "gesture") throw new Error("Unexpected command path");
  try {
    return { ...args, operands: [args.operands[0], structuredClone(tracks)] };
  } catch {
    throw new RpcProtocolError("INVALID_ARGS", "Expected numeric gesture tracks");
  }
}

async function readTracks(deadlineMs: number): Promise<unknown> {
  const timeout = new RpcProtocolError("TIMEOUT", "Gesture input deadline exceeded");
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) throw timeout;
  using _timer = setTimeout(() => process.stdin.destroy(timeout), remaining);
  try {
    return JSON.parse(await text(process.stdin));
  } catch (error) {
    if (error === timeout || Date.now() >= deadlineMs) throw timeout;
    throw new RpcProtocolError("INVALID_ARGS", "Expected gesture tracks as JSON on stdin");
  }
}

async function gestureAction(args: CommandArgs<"gesture">, deadlineMs: number) {
  const [ref, inline] = args.operands;
  const tracks = inline === undefined ? await readTracks(deadlineMs) : inline;
  if (!checkSchema(GestureTracksSchema, tracks) || gestureDurationMs(tracks) === undefined)
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Expected tracks with at least two finite [timeMs, x, y] points each and strictly increasing nonnegative times",
    );
  if (ref === undefined && tracks.some((track) => track.some(([, x, y]) => x < 0 || y < 0)))
    throw new RpcProtocolError("INVALID_ARGS", "Screen coordinates must be nonnegative");
  return {
    action: args.path,
    tracks,
    endAction: args.values.end,
    ...(ref !== undefined && { target: { ref } }),
  };
}

export async function parseInput(
  args: CommandArgs<Action>,
  startedAt: number,
): Promise<InputParams> {
  const { lock, device, app, format } = args.values;
  const deadlineMs = startedAt + args.timeoutMs;
  return {
    ...(args.path === "gesture" ? await gestureAction(args, deadlineMs) : inputAction(args)),
    format,
    deadlineMs,
    ...(lock !== undefined && { lock }),
    ...(device !== undefined && { device }),
    ...(app !== undefined && { app }),
  };
}

export function inputText(input: InputParams, result: InputResult): string {
  const target = (point: { ref: number } | { x: number; y: number } | "center") =>
    point === "center" ? "" : "ref" in point ? `@${point.ref}` : `${point.x},${point.y}`;
  const start = input.action === "key" ? input.key : input.target && target(input.target);
  const end = "direction" in input ? input.direction : "end" in input ? target(input.end) : "";
  const timing =
    "action" in result
      ? `${result.deviceId} via=${result.via} release=${result.release} planned=${result.plannedDurationMs}ms actual=${result.actualDurationMs.toFixed(3)}ms`
      : "";
  const receipt = `${[input.action, start, end, result.delivery, timing].filter(Boolean).join(" ")}\n`;
  const { ui } = result;
  if (!ui) return receipt;
  if (ui.kind === "unavailable")
    return `${receipt}ui: unavailable ${ui.code} ${JSON.stringify(ui.message)}\n`;
  if ("text" in ui) return receipt + ui.text;
  throw new RpcProtocolError("PROTOCOL_MISMATCH", "Expected text input observation");
}
