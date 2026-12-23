import {
  checkSchema,
  DaemonMethod,
  DEFAULT_INPUT_FORMAT,
  DeviceKeySchema,
  GestureDelaySchema,
  GestureDurationSchema,
  type InputErrorData,
  type InputParams,
  type InputResult,
  matchesInputError,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import {
  assertAllowedFlags,
  type CommandArgs,
  type FlagName,
  type ParsedArgs,
  type ParsedFlags,
  parseNodeRef,
} from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

const INPUT_FLAGS: ReadonlySet<FlagName> = new Set<FlagName>([
  "device",
  "app",
  "lock",
  "timeout",
  "pretty",
  "format",
  "duration",
  "interval",
  "distance",
  "hold",
  "pause",
]);

function parseTarget(raw: string) {
  if (raw.startsWith("@")) return { ref: parseNodeRef(raw) };
  const match = /^(\d+(?:\.\d+)?),(\d+(?:\.\d+)?)$/.exec(raw);
  const x = Number(match?.[1]);
  const y = Number(match?.[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new RpcProtocolError("INVALID_ARGS", "Expected screen coordinates x,y in px");
  }
  return { x, y };
}

const keyUsage =
  "key <HOME|BACK|ENTER|DELETE> (BACK Android only, DELETE is backspace; iOS simulator requires Indigo)";

export const inputUsage = [
  keyUsage,
  "tap <@ref|x,y> (screen px)",
  "doubletap <@ref|x,y> [--interval N] (screen px, positive integer ms, default 100)",
  "swipe [@ref|x,y] up|down|left|right [--distance fraction|px] [--duration MS] (defaults 0.5, 300 ms)",
  "swipe x,y x,y [--duration MS]",
  "drag <@ref|x,y> <@ref|x,y> [--hold MS] [--duration MS] [--pause MS] (defaults 0, 300, 0 ms)",
  "drag <@ref|x,y> up|down|left|right [--distance fraction|px] [--hold MS] [--duration MS] [--pause MS]",
  "longpress <@ref|x,y> [--duration N] (screen px, positive integer ms, default 1000)",
];

const inputParsers = {
  key: ({ positionals }: ParsedArgs) => {
    const key = positionals[1];
    if (positionals.length !== 2 || !checkSchema(DeviceKeySchema, key)) {
      throw new RpcProtocolError("INVALID_ARGS", `Expected ${keyUsage}`);
    }
    return { action: "key", key };
  },
  tap: ({ positionals }: ParsedArgs) => ({
    action: "tap",
    target: pressTarget("tap", positionals),
  }),
  doubletap: ({ positionals, flags }: ParsedArgs) => ({
    action: "doubletap",
    target: pressTarget("doubletap", positionals),
    intervalMs: milliseconds(flags, "interval", "100"),
  }),
  longpress: ({ positionals, flags }: ParsedArgs) => ({
    action: "longpress",
    target: pressTarget("longpress", positionals),
    durationMs: milliseconds(flags, "duration", "1000"),
  }),
  swipe: ({ positionals, flags }: ParsedArgs) => swipeArgs(positionals, flags),
  drag: ({ positionals, flags }: ParsedArgs) => {
    const [, from, to] = positionals;
    if (positionals.length !== 3 || from === undefined || to === undefined)
      throw new RpcProtocolError("INVALID_ARGS", "Expected drag <@ref|x,y> <@ref|x,y|direction>");
    const target = parseTarget(from);
    const common = {
      action: "drag",
      target,
      holdMs: milliseconds(flags, "hold", "0"),
      durationMs: milliseconds(flags, "duration", "300"),
      pauseMs: milliseconds(flags, "pause", "0"),
    } as const;
    const path = displacement(to, flags);
    if (path) return { ...common, ...path };
    const end = parseTarget(to);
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

export function validateInputFlags({ flags, positionals, repeated }: ParsedArgs): void {
  if (flags.values.interval !== undefined && positionals[0] !== "doubletap") {
    throw new RpcProtocolError("INVALID_ARGS", "--interval requires doubletap");
  }
  const moving = positionals[0] === "swipe" || positionals[0] === "drag";
  if (flags.values.duration !== undefined && positionals[0] !== "longpress" && !moving)
    throw new RpcProtocolError("INVALID_ARGS", "--duration requires longpress, swipe or drag");
  if (flags.values.distance !== undefined && !moving)
    throw new RpcProtocolError("INVALID_ARGS", "--distance requires swipe or drag");
  if (
    (flags.values.hold !== undefined || flags.values.pause !== undefined) &&
    positionals[0] !== "drag"
  )
    throw new RpcProtocolError("INVALID_ARGS", "--hold and --pause require drag");
  if (isInputAction(positionals[0]) && repeated !== undefined) {
    throw new RpcProtocolError("INVALID_ARGS", `Repeated option: ${repeated}`);
  }
}

export function parseInput(
  action: keyof typeof inputParsers,
  args: CommandArgs,
  startedAt: number,
): InputParams {
  const { flags, lock, device, app, timeoutMs } = args;
  assertAllowedFlags(flags, INPUT_FLAGS, action);
  const format = flags.values.format ?? DEFAULT_INPUT_FORMAT;
  if (format !== "text" && format !== "json")
    throw new RpcProtocolError("INVALID_ARGS", "Expected --format text or json");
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
    // Allow the daemon's timeout receipt to arrive after the input deadline.
    return callDaemon(DaemonMethod.INPUT, input, remaining + 200, () => {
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

function pressTarget(action: string, positionals: readonly string[]) {
  const raw = positionals[1];
  if (positionals.length !== 2 || raw === undefined) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Expected exactly one ${action} target: @ref or x,y`,
    );
  }
  return parseTarget(raw);
}

function milliseconds(
  flags: ParsedFlags,
  flag: "duration" | "interval" | "hold" | "pause",
  fallback: string,
) {
  const raw = flags.values[flag] ?? fallback;
  const durationMs = Number(raw);
  const schema = flag === "hold" || flag === "pause" ? GestureDelaySchema : GestureDurationSchema;
  if (!/^\d+$/.test(raw) || !checkSchema(schema, durationMs)) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Expected --${flag} in integer milliseconds (${schema.minimum}–${schema.maximum})`,
    );
  }
  return durationMs;
}

function swipeArgs(args: readonly string[], flags: ParsedFlags) {
  const last = args.at(-1);
  if (last === undefined || args.length < 2 || args.length > 3)
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Expected swipe [@ref|x,y] direction or swipe x,y x,y",
    );
  const target = args.length === 3 ? parseTarget(args[1] ?? "") : "center";
  const common = { action: "swipe", durationMs: milliseconds(flags, "duration", "300") } as const;
  const path = displacement(last, flags);
  if (path) return { ...common, target, ...path } as const;
  const end = parseTarget(last);
  if (
    target === "center" ||
    "ref" in target ||
    "ref" in end ||
    (target.x === end.x && target.y === end.y)
  )
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Explicit swipe needs two distinct coordinates and no --distance",
    );
  return { ...common, target, end };
}

function displacement(direction: string, flags: ParsedFlags) {
  const raw = flags.values.distance;
  if (direction !== "up" && direction !== "down" && direction !== "left" && direction !== "right") {
    if (raw !== undefined)
      throw new RpcProtocolError("INVALID_ARGS", "--distance requires a direction");
    return undefined;
  }
  if (raw === undefined) return { direction } as const;
  const distance = Number(raw);
  if (
    !(
      (/^\d+$/.test(raw) && Number.isSafeInteger(distance) && distance > 0) ||
      (/^0?\.\d+$/.test(raw) && distance > 0 && distance < 1)
    )
  )
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Expected --distance as a fraction (0,1) or positive integer px",
    );
  return { direction, distance } as const;
}
