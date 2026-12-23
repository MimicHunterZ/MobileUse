import { parseDurationMs } from "@mimichunterz/mobileuse-mused/client";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string | boolean>;
  repeated: string | undefined;
}

export interface CommandArgs extends ParsedArgs {
  device: string | undefined;
  app: string | undefined;
  lock: string | undefined;
  timeoutMs: number;
}

export const EVAL_VALUE_FLAGS = ["file", "thread", "runtime", "library"] as const;
const evalOptions = EVAL_VALUE_FLAGS.map((key) => `--${key}`);

const VALUE_FLAGS = new Set([
  "-d",
  "--device",
  "-a",
  "--app",
  "-l",
  "--lock",
  "--timeout",
  "--duration",
  "--interval",
  "--hold",
  "--pause",
  "--distance",
  "--ttl",
  "--note",
  "--depth",
  "--format",
  ...evalOptions,
  "--class",
  "--id",
]);

const BOOL_FLAGS = new Set([
  "--pretty",
  "--full",
  "--force",
  "--exact",
  "--version",
  "-v",
  "--help",
  "-h",
]);

export function parseArgv(argv: readonly string[], positionals: string[]): ParsedArgs {
  const flags = new Map<string, string | boolean>();
  let repeated: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;

    if (token === "--" && positionals[0] === "eval") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (token.startsWith("-") && token !== "-") {
      const eqIdx = token.indexOf("=");
      const name = eqIdx >= 0 ? token.slice(0, eqIdx) : token;
      const inlineVal = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;

      if (flags.has(normalizeFlag(name))) repeated = name;
      if (VALUE_FLAGS.has(name)) {
        const val = inlineVal ?? argv[++i];
        if (val === undefined) {
          throw new RpcProtocolError("INVALID_ARGS", `Missing value for option ${name}`);
        }
        flags.set(normalizeFlag(name), val);
        continue;
      }

      if (BOOL_FLAGS.has(name)) {
        if (inlineVal !== undefined) {
          throw new RpcProtocolError("INVALID_ARGS", `Flag ${name} does not accept a value`);
        }
        flags.set(normalizeFlag(name), true);
        continue;
      }

      throw new RpcProtocolError("INVALID_ARGS", `Unknown option: ${name}`);
    }

    positionals.push(token);
  }
  if (positionals[0] !== "eval" && EVAL_VALUE_FLAGS.some((key) => flags.has(key))) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `${new Intl.ListFormat("en-US").format(evalOptions)} require eval`,
    );
  }
  return { flags, positionals, repeated };
}

export function commandArgs(
  args: ParsedArgs,
  env: Partial<Record<"MUSE_DEVICE" | "MUSE_APP" | "MUSE_LOCK", string | undefined>>,
): CommandArgs {
  const { flags } = args;
  const device = getStringFlag(flags, "device") ?? env.MUSE_DEVICE;
  const app = getStringFlag(flags, "app") ?? env.MUSE_APP;
  const lock = getStringFlag(flags, "lock") ?? env.MUSE_LOCK;
  const timeoutRaw = getStringFlag(flags, "timeout");
  const timeoutMs = timeoutRaw ? parseDurationMs(timeoutRaw, "timeout") : 10_000;
  return { ...args, device, app, lock, timeoutMs };
}

export function snapshotTarget({ lock, device, app }: CommandArgs) {
  return {
    ...(lock ? { lock } : {}),
    ...(device ? { device } : {}),
    ...(app ? { app } : {}),
  };
}

function normalizeFlag(flag: string): string {
  switch (flag) {
    case "-d":
      return "device";
    case "-a":
      return "app";
    case "-l":
      return "lock";
    case "-v":
      return "version";
    case "-h":
      return "help";
    default:
      return flag.replace(/^--/, "");
  }
}

export function getStringFlag(
  flags: Map<string, string | boolean>,
  key: string,
): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

export function parseNodeRef(raw: string): number {
  const match = /^@(\d+)$/.exec(raw);
  if (!match?.[1]) {
    throw new RpcProtocolError("INVALID_ARGS", `Invalid node reference "${raw}": expected @<id>`);
  }
  const id = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(id) || id <= 0) {
    throw new RpcProtocolError("INVALID_ARGS", `Invalid node reference "${raw}": id must be > 0`);
  }
  return id;
}
