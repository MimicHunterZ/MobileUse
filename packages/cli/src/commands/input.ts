import {
  checkSchema,
  DaemonMethod,
  type DeviceKey,
  DeviceKeySchema,
  GestureDurationSchema,
  type InputParams,
  type InputResult,
  InputResultSchema,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, getStringFlag, type ParsedArgs, parseNodeRef } from "../argv.ts";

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
  "swipe [@ref|x,y] up|down|left|right [--distance fraction|px] [--duration MS] (defaults 0.5, 300 ms)",
  "swipe x,y x,y [--duration MS]",
  "longpress <@ref|x,y> [--duration N] (screen px, positive integer ms, default 1000)",
];

const inputParsers = {
  key: ({ positionals }: ParsedArgs) => {
    const key = positionals[1];
    if (positionals.length !== 2 || !checkSchema<DeviceKey>(DeviceKeySchema, key)) {
      throw new RpcProtocolError("INVALID_ARGS", `Expected ${keyUsage}`);
    }
    return { action: "key", key };
  },
  tap: ({ positionals }: ParsedArgs) => ({
    action: "tap",
    target: pressTarget("tap", positionals),
  }),
  longpress: ({ positionals, flags }: ParsedArgs) => ({
    action: "longpress",
    target: pressTarget("longpress", positionals),
    durationMs: duration(flags, "1000"),
  }),
  swipe: ({ positionals, flags }: ParsedArgs) => swipeArgs(positionals, flags),
} satisfies { [Action in InputParams["action"]]: (args: ParsedArgs) => { action: Action } };

export function isInputAction(action: string | undefined): action is keyof typeof inputParsers {
  return action !== undefined && Object.hasOwn(inputParsers, action);
}

export function validateInputFlags({ flags, positionals, repeated }: ParsedArgs): void {
  if (flags.has("duration") && positionals[0] !== "longpress" && positionals[0] !== "swipe") {
    throw new RpcProtocolError("INVALID_ARGS", "--duration requires longpress or swipe");
  }
  if (flags.has("distance") && positionals[0] !== "swipe")
    throw new RpcProtocolError("INVALID_ARGS", "--distance requires swipe");
  if (isInputAction(positionals[0]) && repeated) {
    throw new RpcProtocolError("INVALID_ARGS", `Repeated option: ${repeated}`);
  }
}

export function parseInput(
  action: keyof typeof inputParsers,
  args: CommandArgs,
  startedAt: number,
): InputParams {
  const { flags, lock, device, app, timeoutMs } = args;
  for (const [flag, value] of flags) {
    if (
      !["device", "app", "lock", "timeout", "pretty", "duration", "distance"].includes(flag) ||
      value === ""
    ) {
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${action} option --${flag}`);
    }
  }
  return {
    ...inputParsers[action](args),
    deadlineMs: startedAt + timeoutMs,
    ...(lock !== undefined && { lock }),
    ...(device !== undefined && { device }),
    ...(app !== undefined && { app }),
  };
}

export async function requestInput(rpc: RpcConnection, input: InputParams, onRequest: () => void) {
  const remaining = input.deadlineMs - Date.now();
  if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
  onRequest();
  // Allow the daemon's timeout receipt to arrive after the input deadline.
  const data = await rpc.request(DaemonMethod.INPUT, input, { timeoutMs: remaining + 200 });
  if (!checkSchema<InputResult>(InputResultSchema, data) || !matchesReceipt(input, data)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid input receipt");
  }
  return data;
}

function matchesReceipt(input: InputParams, data: InputResult): boolean {
  if (input.action === "key") return "key" in data && data.key === input.key;
  if ("key" in data || (input.action === "swipe") !== (data.end !== undefined)) return false;
  return input.target !== "center" && "ref" in input.target
    ? "target" in data && data.target === `@${input.target.ref}`
    : !("target" in data);
}

function pressTarget(action: string, positionals: string[]) {
  if (positionals.length !== 2 || !positionals[1]) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Expected exactly one ${action} target: @ref or x,y`,
    );
  }
  return parseTarget(positionals[1]);
}

function duration(flags: ParsedArgs["flags"], fallback: string) {
  const raw = getStringFlag(flags, "duration") ?? fallback;
  const durationMs = Number(raw);
  if (!/^\d+$/.test(raw) || !checkSchema<number>(GestureDurationSchema, durationMs)) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Expected --duration in positive integer milliseconds (1–2147483647)",
    );
  }
  return durationMs;
}

function swipeArgs(args: string[], flags: ParsedArgs["flags"]) {
  const last = args.at(-1);
  if (!last || args.length < 2 || args.length > 3)
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Expected swipe [@ref|x,y] direction or swipe x,y x,y",
    );
  const target = args.length === 3 ? parseTarget(args[1] ?? "") : "center";
  const raw = getStringFlag(flags, "distance");
  const common = { action: "swipe", durationMs: duration(flags, "300") } as const;
  if (last === "up" || last === "down" || last === "left" || last === "right") {
    const distance = Number(raw);
    if (
      raw !== undefined &&
      !(
        (/^\d+$/.test(raw) && Number.isSafeInteger(distance) && distance > 0) ||
        (/^0?\.\d+$/.test(raw) && distance > 0 && distance < 1)
      )
    )
      throw new RpcProtocolError(
        "INVALID_ARGS",
        "Expected --distance as a fraction (0,1) or positive integer px",
      );
    return { ...common, target, direction: last, ...(raw !== undefined && { distance }) } as const;
  }
  const end = parseTarget(last);
  if (
    raw !== undefined ||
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
