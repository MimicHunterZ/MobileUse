import {
  getDaemonMetadata,
  type MusePaths,
  parseDurationMs,
} from "@mimichunterz/mobileuse-mused/client";
import {
  type AppsListParams,
  checkSchema,
  DaemonMethod,
  DEFAULT_TREE_FORMAT,
  type DeviceKey,
  DeviceKeySchema,
  type FindParams,
  GestureDurationSchema,
  type InputErrorData,
  InputErrorDataSchema,
  type InputParams,
  type InputResult,
  InputResultSchema,
  type JsonValue,
  type LockAcquireParams,
  type LockReleaseParams,
  stringifyJson,
  type TreeGetParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { connectToDaemon } from "./daemon-client.ts";
import { exitCodeForError } from "./exit-codes.ts";

export const CLI_VERSION = "0.1.0";

export interface CliRunOptions {
  paths?: MusePaths;
  env?: Record<string, string | undefined>;
  daemonBinPath?: string;
}

export interface CliRunResult {
  exitCode: number;
  stdout: string;
}

interface ParsedArgs {
  positionals: string[];
  flags: Map<string, string | boolean>;
}

const VALUE_FLAGS = new Set([
  "-d",
  "--device",
  "-a",
  "--app",
  "-l",
  "--lock",
  "--timeout",
  "--duration",
  "--distance",
  "--ttl",
  "--note",
  "--depth",
  "--format",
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

function parseArgv(argv: readonly string[], positionals: string[]): Map<string, string | boolean> {
  const flags = new Map<string, string | boolean>();
  let repeated: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;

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

  if (flags.has("duration") && positionals[0] !== "longpress" && positionals[0] !== "swipe") {
    throw new RpcProtocolError("INVALID_ARGS", "--duration requires longpress or swipe");
  }
  if (flags.has("distance") && positionals[0] !== "swipe")
    throw new RpcProtocolError("INVALID_ARGS", "--distance requires swipe");
  if (isInputAction(positionals[0]) && repeated) {
    throw new RpcProtocolError("INVALID_ARGS", `Repeated option: ${repeated}`);
  }
  return flags;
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

function getStringFlag(flags: Map<string, string | boolean>, key: string): string | undefined {
  const v = flags.get(key);
  return typeof v === "string" ? v : undefined;
}

function formatJson(value: unknown, pretty: boolean): string {
  return `${stringifyJson(value, pretty)}\n`;
}

function parseNodeRef(raw: string): number {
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

function isInputAction(action: string | undefined): action is keyof typeof inputParsers {
  return action !== undefined && Object.hasOwn(inputParsers, action);
}

function inputArgs(action: keyof typeof inputParsers, args: ParsedArgs) {
  const { flags } = args;
  for (const [flag, value] of flags) {
    if (
      !["device", "app", "lock", "timeout", "pretty", "duration", "distance"].includes(flag) ||
      value === ""
    ) {
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${action} option --${flag}`);
    }
  }
  return inputParsers[action](args);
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

export async function runCli(
  argv: readonly string[],
  options: CliRunOptions = {},
): Promise<CliRunResult> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  let commandName = "muse";
  let pretty = argv.includes("--pretty");
  const positionals: string[] = [];
  let inputFailure: InputErrorData = { delivery: "not_sent" };

  try {
    const flags = parseArgv(argv, positionals);
    pretty = flags.get("pretty") === true;

    if (flags.get("version") === true) {
      const daemon = getDaemonMetadata();
      return {
        exitCode: 0,
        stdout: formatJson(
          {
            ok: true,
            command: "version",
            data: { cli: CLI_VERSION, daemon: daemon.version, protocol: daemon.protocol },
            meta: { schema: "muse.v1", ms: Date.now() - startedAt },
          },
          pretty,
        ),
      };
    }

    const cmd = positionals[0];
    if (!cmd || flags.get("help") === true) {
      return {
        exitCode: 0,
        stdout: formatJson(
          {
            ok: true,
            command: "help",
            data: {
              commands: [
                "daemon status",
                "daemon stop",
                "devices",
                "apps",
                "lock [--ttl 10m] [--note <text>]",
                "unlock [--force]",
                "locks",
                "tree [@ref] [--full] [--depth N] [--format yaml|json|text]",
                keyUsage,
                "tap <@ref|x,y> (screen px)",
                "swipe [@ref|x,y] up|down|left|right [--distance fraction|px] [--duration MS] (defaults 0.5, 300 ms)",
                "swipe x,y x,y [--duration MS]",
                "longpress <@ref|x,y> [--duration N] (screen px, positive integer ms, default 1000)",
                "find [text] [--class C] [--id ID] [--exact]",
              ],
            },
            meta: { schema: "muse.v1", ms: Date.now() - startedAt },
          },
          pretty,
        ),
      };
    }

    commandName = cmd;
    const device = getStringFlag(flags, "device") ?? env.MUSE_DEVICE;
    const app = getStringFlag(flags, "app") ?? env.MUSE_APP;
    const lock = getStringFlag(flags, "lock") ?? env.MUSE_LOCK;
    const timeoutRaw = getStringFlag(flags, "timeout");
    const timeoutMs = timeoutRaw ? parseDurationMs(timeoutRaw, "timeout") : 10_000;

    if (cmd === "daemon") {
      const sub = positionals[1];
      commandName = sub ? `daemon ${sub}` : "daemon";
      if (sub === "status") {
        const rpc = await connectToDaemon({
          paths: options.paths,
          autoStart: false,
          daemonBinPath: options.daemonBinPath,
        });
        if (!rpc) {
          return {
            exitCode: 0,
            stdout: formatJson(
              {
                ok: true,
                command: commandName,
                data: { running: false },
                meta: { schema: "muse.v1", ms: Date.now() - startedAt },
              },
              pretty,
            ),
          };
        }
        try {
          const data = await rpc.request(DaemonMethod.DAEMON_STATUS, {}, { timeoutMs });
          return {
            exitCode: 0,
            stdout: formatJson(
              {
                ok: true,
                command: commandName,
                data,
                meta: { schema: "muse.v1", ms: Date.now() - startedAt },
              },
              pretty,
            ),
          };
        } finally {
          rpc.close();
        }
      }

      if (sub === "stop") {
        const rpc = await connectToDaemon({
          paths: options.paths,
          autoStart: false,
          daemonBinPath: options.daemonBinPath,
        });
        if (!rpc) {
          return {
            exitCode: 0,
            stdout: formatJson(
              {
                ok: true,
                command: commandName,
                data: { stopping: false, running: false },
                meta: { schema: "muse.v1", ms: Date.now() - startedAt },
              },
              pretty,
            ),
          };
        }
        try {
          const data = await rpc.request(DaemonMethod.DAEMON_STOP, {}, { timeoutMs });
          return {
            exitCode: 0,
            stdout: formatJson(
              {
                ok: true,
                command: commandName,
                data,
                meta: { schema: "muse.v1", ms: Date.now() - startedAt },
              },
              pretty,
            ),
          };
        } finally {
          rpc.close();
        }
      }

      throw new RpcProtocolError(
        "INVALID_ARGS",
        `Unknown daemon subcommand "${sub ?? ""}": expected status or stop`,
      );
    }

    const input: InputParams | undefined = isInputAction(cmd)
      ? {
          ...inputArgs(cmd, { positionals, flags }),
          deadlineMs: startedAt + timeoutMs,
          ...(lock !== undefined && { lock }),
          ...(device !== undefined && { device }),
          ...(app !== undefined && { app }),
        }
      : undefined;
    const rpc = await connectToDaemon({
      paths: options.paths,
      autoStart: true,
      daemonBinPath: options.daemonBinPath,
    });
    if (!rpc) {
      throw new RpcProtocolError("DISCONNECTED", "Could not connect to mused");
    }

    const success = (data: JsonValue): CliRunResult => ({
      exitCode: 0,
      stdout: formatJson(
        {
          ok: true,
          command: commandName,
          data,
          meta: { schema: "muse.v1", ms: Date.now() - startedAt },
        },
        pretty,
      ),
    });
    try {
      if (input) {
        const remaining = input.deadlineMs - Date.now();
        if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
        inputFailure = { delivery: "unknown", release: "unknown" };
        // Allow the daemon's timeout receipt to arrive after the input deadline.
        const data = await rpc.request(DaemonMethod.INPUT, input, { timeoutMs: remaining + 200 });
        if (!checkSchema<InputResult>(InputResultSchema, data) || !matchesReceipt(input, data)) {
          throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid input receipt");
        }
        return success(data);
      }

      let data: JsonValue;

      switch (cmd) {
        case "devices":
          data = await rpc.request(DaemonMethod.DEVICES_LIST, {}, { timeoutMs });
          break;

        case "apps":
          data = await rpc.request(
            DaemonMethod.APPS_LIST,
            { ...(device ? { device } : {}) } satisfies AppsListParams,
            { timeoutMs },
          );
          break;

        case "lock": {
          const ttl = getStringFlag(flags, "ttl");
          const note = getStringFlag(flags, "note");
          data = await rpc.request(
            DaemonMethod.LOCK_ACQUIRE,
            {
              ...(device ? { device } : {}),
              ...(ttl ? { ttl } : {}),
              ...(note ? { note } : {}),
            } satisfies LockAcquireParams,
            { timeoutMs },
          );
          break;
        }

        case "unlock": {
          const force = flags.get("force") === true;
          data = await rpc.request(
            DaemonMethod.LOCK_RELEASE,
            {
              ...(lock ? { lock } : {}),
              ...(device ? { device } : {}),
              ...(force ? { force: true } : {}),
            } satisfies LockReleaseParams,
            { timeoutMs },
          );
          break;
        }

        case "locks":
          data = await rpc.request(DaemonMethod.LOCK_LIST, {}, { timeoutMs });
          break;

        case "tree": {
          const refArg = positionals[1];
          if (positionals.length > 2) {
            throw new RpcProtocolError("INVALID_ARGS", `Unexpected argument: ${positionals[2]}`);
          }
          const rootId = refArg ? parseNodeRef(refArg) : undefined;
          const full = flags.get("full") === true;
          const formatRaw = getStringFlag(flags, "format") ?? DEFAULT_TREE_FORMAT;
          if (formatRaw !== "yaml" && formatRaw !== "json" && formatRaw !== "text") {
            throw new RpcProtocolError(
              "INVALID_ARGS",
              `Invalid --format "${formatRaw}": expected yaml, json or text`,
            );
          }
          const depthRaw = getStringFlag(flags, "depth");
          let depth: number | undefined;
          if (depthRaw !== undefined) {
            if (!/^\d+$/.test(depthRaw)) {
              throw new RpcProtocolError(
                "INVALID_ARGS",
                `Invalid --depth "${depthRaw}": expected integer >= 1`,
              );
            }
            depth = Number.parseInt(depthRaw, 10);
            if (depth < 1) {
              throw new RpcProtocolError("INVALID_ARGS", "--depth must be >= 1");
            }
          }

          data = await rpc.request(
            DaemonMethod.TREE_GET,
            {
              ...(lock ? { lock } : {}),
              ...(device ? { device } : {}),
              ...(app ? { app } : {}),
              ...(rootId !== undefined ? { rootId } : {}),
              ...(full ? { full: true } : {}),
              ...(depth !== undefined ? { depth } : {}),
              format: formatRaw,
            } satisfies TreeGetParams,
            { timeoutMs },
          );

          if (formatRaw !== "json") {
            if (
              !data ||
              typeof data !== "object" ||
              Array.isArray(data) ||
              typeof data[formatRaw] !== "string"
            ) {
              throw new RpcProtocolError(
                "PROTOCOL_MISMATCH",
                `mused tree.get did not return ${formatRaw} payload`,
              );
            }
            return { exitCode: 0, stdout: data[formatRaw] };
          }
          break;
        }

        case "find": {
          if (positionals.length > 2) {
            throw new RpcProtocolError("INVALID_ARGS", `Unexpected argument: ${positionals[2]}`);
          }
          const text = positionals[1];
          const className = getStringFlag(flags, "class");
          const testId = getStringFlag(flags, "id");
          if (text === undefined && className === undefined && testId === undefined) {
            throw new RpcProtocolError(
              "INVALID_ARGS",
              "find needs at least one of <text>, --class or --id",
            );
          }
          data = await rpc.request(
            DaemonMethod.FIND,
            {
              ...(lock ? { lock } : {}),
              ...(device ? { device } : {}),
              ...(app ? { app } : {}),
              ...(text !== undefined ? { text } : {}),
              ...(className !== undefined ? { className } : {}),
              ...(testId !== undefined ? { testId } : {}),
              ...(flags.get("exact") === true ? { exact: true } : {}),
            } satisfies FindParams,
            { timeoutMs },
          );
          break;
        }

        default:
          throw new RpcProtocolError("INVALID_ARGS", `Unknown command: ${cmd}`);
      }

      return success(data);
    } finally {
      rpc.close();
    }
  } catch (err) {
    const action = positionals[0];
    const input = isInputAction(action);
    if (input) commandName = action;
    const error =
      err instanceof RpcProtocolError
        ? err
        : new RpcProtocolError("INTERNAL", err instanceof Error ? err.message : String(err));
    const data =
      input && !checkSchema<InputErrorData>(InputErrorDataSchema, error.data)
        ? inputFailure
        : error.data;
    return {
      exitCode: exitCodeForError(error.code),
      stdout: formatJson(
        {
          ok: false,
          command: commandName,
          error: { code: error.code, message: error.message, ...(data && { data }) },
          meta: { schema: "muse.v1", ms: Date.now() - startedAt },
        },
        pretty,
      ),
    };
  }
}
