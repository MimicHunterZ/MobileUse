import { parseDurationMs } from "@mimichunterz/mobileuse-mused/client";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export const EVAL_VALUE_FLAGS = ["file", "thread", "runtime", "library"] as const;

export const VALUE_FLAG_NAMES = [
  "device",
  "app",
  "lock",
  "timeout",
  "duration",
  "interval",
  "hold",
  "pause",
  "distance",
  "ttl",
  "note",
  "depth",
  "format",
  ...EVAL_VALUE_FLAGS,
  "class",
  "id",
] as const;
export type ValueFlagName = (typeof VALUE_FLAG_NAMES)[number];

export const BOOL_FLAG_NAMES = ["pretty", "full", "force", "exact", "version", "help"] as const;
export type BoolFlagName = (typeof BOOL_FLAG_NAMES)[number];

export type FlagName = ValueFlagName | BoolFlagName;

export const SHORT_FLAG_ALIASES = {
  "-d": "device",
  "-a": "app",
  "-l": "lock",
  "-v": "version",
  "-h": "help",
} as const satisfies Record<string, FlagName>;

export interface ParsedFlags {
  readonly values: Partial<Record<ValueFlagName, string>>;
  readonly booleans: ReadonlySet<BoolFlagName>;
}

export interface ParsedArgs {
  readonly positionals: readonly string[];
  readonly flags: ParsedFlags;
  readonly repeated: string | undefined;
}

export interface CommandArgs extends ParsedArgs {
  readonly device: string | undefined;
  readonly app: string | undefined;
  readonly lock: string | undefined;
  readonly timeoutMs: number;
}

export class ParseArgvError extends RpcProtocolError {
  readonly command: string | undefined;

  constructor(message: string, command: string | undefined) {
    super("INVALID_ARGS", message);
    this.command = command;
  }
}

const evalOptions = EVAL_VALUE_FLAGS.map((key) => `--${key}`);

const VALUE_FLAG_BY_TOKEN = new Map<string, ValueFlagName>(
  VALUE_FLAG_NAMES.map((name) => [`--${name}`, name]),
);
const BOOL_FLAG_BY_TOKEN = new Map<string, BoolFlagName>(
  BOOL_FLAG_NAMES.map((name) => [`--${name}`, name]),
);
for (const [alias, target] of Object.entries(SHORT_FLAG_ALIASES)) {
  const valueTarget = VALUE_FLAG_BY_TOKEN.get(`--${target}`);
  if (valueTarget !== undefined) VALUE_FLAG_BY_TOKEN.set(alias, valueTarget);
  const boolTarget = BOOL_FLAG_BY_TOKEN.get(`--${target}`);
  if (boolTarget !== undefined) BOOL_FLAG_BY_TOKEN.set(alias, boolTarget);
}

export function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const values: Partial<Record<ValueFlagName, string>> = {};
  const booleans = new Set<BoolFlagName>();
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

      const valueFlag = VALUE_FLAG_BY_TOKEN.get(name);
      if (valueFlag !== undefined) {
        if (values[valueFlag] !== undefined) repeated = name;
        const val = inlineVal ?? argv[++i];
        if (val === undefined) {
          throw new ParseArgvError(`Missing value for option ${name}`, positionals[0]);
        }
        values[valueFlag] = val;
        continue;
      }

      const boolFlag = BOOL_FLAG_BY_TOKEN.get(name);
      if (boolFlag !== undefined) {
        if (booleans.has(boolFlag)) repeated = name;
        if (inlineVal !== undefined) {
          throw new ParseArgvError(`Flag ${name} does not accept a value`, positionals[0]);
        }
        booleans.add(boolFlag);
        continue;
      }

      throw new ParseArgvError(`Unknown option: ${name}`, positionals[0]);
    }

    positionals.push(token);
  }
  if (positionals[0] !== "eval" && EVAL_VALUE_FLAGS.some((key) => values[key] !== undefined)) {
    throw new ParseArgvError(
      `${new Intl.ListFormat("en-US").format(evalOptions)} require eval`,
      positionals[0],
    );
  }
  return { flags: { values, booleans }, positionals, repeated };
}

export function assertAllowedFlags(
  flags: ParsedFlags,
  allowed: ReadonlySet<FlagName>,
  commandLabel: string,
): void {
  for (const key of VALUE_FLAG_NAMES) {
    const value = flags.values[key];
    if (value === undefined) continue;
    if (!allowed.has(key) || value === "") {
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${commandLabel} option --${key}`);
    }
  }
  for (const key of flags.booleans) {
    if (!allowed.has(key)) {
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${commandLabel} option --${key}`);
    }
  }
}

function nonEmptyEnv(value: string | undefined): string | undefined {
  return value !== undefined && value !== "" ? value : undefined;
}

export function commandArgs(
  args: ParsedArgs,
  env: Partial<Record<"MUSE_DEVICE" | "MUSE_APP" | "MUSE_LOCK", string | undefined>>,
): CommandArgs {
  const { flags } = args;
  const device = flags.values.device ?? nonEmptyEnv(env.MUSE_DEVICE);
  const app = flags.values.app ?? nonEmptyEnv(env.MUSE_APP);
  const lock = flags.values.lock ?? nonEmptyEnv(env.MUSE_LOCK);
  const timeoutRaw = flags.values.timeout;
  const timeoutMs = timeoutRaw !== undefined ? parseDurationMs(timeoutRaw, "timeout") : 10_000;
  if (timeoutMs > MAX_RPC_TIMEOUT_MS) {
    throw new RpcProtocolError("INVALID_ARGS", `--timeout must not exceed ${MAX_RPC_TIMEOUT_MS}ms`);
  }
  return { ...args, device, app, lock, timeoutMs };
}

export function snapshotTarget({ lock, device, app }: CommandArgs) {
  return {
    ...(lock !== undefined ? { lock } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(app !== undefined ? { app } : {}),
  };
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
