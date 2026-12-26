import { isProxy } from "node:util/types";
import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { prettyOption, queryOptions, targetOptions, timeoutOption } from "./definitions/options.ts";
import { commands } from "./definitions/runtime.ts";
import { commandOptions, type Usage, type ValueType } from "./definitions/types.ts";

type Path = keyof typeof commands;
type Spec = (typeof commands)[Path];
type Token =
  | (typeof queryOptions)[number]
  | Spec["options"][number]
  | Spec["usages"][number]["options"][number];
type ValueFlagName = Extract<Token, { kind: "value" }>["name"];
type BoolFlagName = Extract<Token, { kind: "flag" }>["name"];

interface ParsedFlags {
  readonly values: Partial<Record<ValueFlagName, string>>;
  readonly booleans: ReadonlySet<BoolFlagName>;
}

export interface ParsedArgs {
  readonly path: Path | "daemon" | "skill" | undefined;
  readonly positionals: readonly string[];
  readonly flags: ParsedFlags;
}

type ParsedValue<T> = T extends { parse(raw: string): infer V } ? Exclude<V, undefined> : string;
type Operands<A extends Usage["args"]> = {
  [I in keyof A]: A[I] extends { optional: true }
    ? ParsedValue<A[I]> | undefined
    : ParsedValue<A[I]>;
};
type Values<S extends Spec> = {
  [O in Extract<
    S["options"][number] | S["usages"][number]["options"][number],
    { kind: "value" }
  > as O["name"]]: O extends { default: string } | { required: true }
    ? ParsedValue<O["value"]>
    : ParsedValue<O["value"]> | undefined;
};

export type CommandArgs<P extends Path = Path> = {
  [K in P]: {
    readonly path: K;
    readonly operands: Operands<(typeof commands)[K]["usages"][number]["args"]>;
    readonly values: Values<(typeof commands)[K]>;
    readonly booleans: ParsedFlags["booleans"];
    readonly timeoutMs: number;
  };
}[P];

export class ParseArgvError extends RpcProtocolError {
  readonly command: string | undefined;

  constructor(message: string, command: string | undefined) {
    super("INVALID_ARGS", message);
    this.command = command;
  }
}

interface CommandShape {
  words: string[];
  maxArgs: number;
  options: readonly Token[];
  usages: readonly { args: Usage["args"]; options: readonly Token[] }[];
}

const shapes = new Map<Path, CommandShape>();
for (const path of Object.keys(commands) as Path[]) {
  const spec = commands[path];
  shapes.set(path, {
    words: path.split(" "),
    maxArgs: Math.max(...spec.usages.map((usage) => usage.args.length)),
    options: commandOptions(spec),
    usages: spec.usages.map(({ args, options }) => ({
      args,
      options: [...spec.options, ...options],
    })),
  });
}

const tokens = new Map<string, Token>();
function register(option: Token) {
  tokens.set(`--${option.name}`, option);
  if ("alias" in option) tokens.set(option.alias, option);
}
for (const option of queryOptions) register(option);
for (const shape of shapes.values()) for (const option of shape.options) register(option);

function commandPath(positionals: readonly string[]) {
  let best: Path | undefined;
  for (const [path, shape] of shapes) {
    if (!shape.words.every((word, index) => positionals[index] === word)) continue;
    if (!best || path.length > best.length) best = path;
  }
  if (best) return best;
  if (positionals.length === 1 && (positionals[0] === "daemon" || positionals[0] === "skill"))
    return positionals[0];
  return undefined;
}

function optionName(token: string) {
  const eq = token.indexOf("=");
  return eq < 0 ? token : token.slice(0, eq);
}

export function parseArgv(argv: readonly string[]): ParsedArgs {
  const positionals: string[] = [];
  const values: ParsedFlags["values"] = {};
  const booleans = new Set<BoolFlagName>();
  const explicit = new Set<string>();
  let repeated: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;
    if (token === "--" && positionals[0] === "eval") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith("-") || token === "-") {
      positionals.push(token);
      continue;
    }
    const name = optionName(token);
    const inline = name.length !== token.length;
    const option = tokens.get(name);
    if (!option) throw new ParseArgvError(`Unknown option: ${name}`, commandPath(positionals));
    if (explicit.has(option.name)) repeated = name;
    explicit.add(option.name);
    if (option.kind === "flag") {
      if (inline)
        throw new ParseArgvError(`Flag ${name} does not accept a value`, commandPath(positionals));
      booleans.add(option.name);
      continue;
    }
    const value = inline ? token.slice(name.length + 1) : argv[++i];
    if (
      value === undefined ||
      (!inline && (value.startsWith("--") || tokens.has(optionName(value))))
    ) {
      throw new ParseArgvError(`Missing value for option ${name}`, commandPath(positionals));
    }
    values[option.name] = value;
  }

  const path = commandPath(positionals);
  if (repeated) throw new ParseArgvError(`Repeated option: ${repeated}`, path);
  if (!path && positionals[0] !== undefined) {
    const command = positionals[0];
    const subcommand = positionals[1];
    const choices = [...shapes.values()]
      .filter(({ words }) => words[0] === command && words.length === 2)
      .map(({ words }) => words[1]);
    if (subcommand !== undefined && choices.length > 0) {
      throw new ParseArgvError(
        `Unknown ${command} subcommand "${subcommand}": expected ${choices.join(" or ")}`,
        subcommand ? `${command} ${subcommand}` : command,
      );
    }
    throw new ParseArgvError(`Unknown command: ${command}`, command);
  }
  const shape = path && path !== "daemon" && path !== "skill" ? shapes.get(path) : undefined;
  const allowed = [...queryOptions, ...(shape?.options ?? [prettyOption])];
  for (const name of explicit) {
    if (!allowed.some((option) => option.name === name))
      throw new ParseArgvError(`Invalid ${path ?? "global"} option --${name}`, path);
  }
  if (shape) {
    const extra = positionals[shape.words.length + shape.maxArgs];
    if (extra !== undefined) throw new ParseArgvError(`Unexpected argument: ${extra}`, path);
  }
  return { path, flags: { values, booleans }, positionals };
}

function parseValue(type: ValueType, raw: string) {
  if (raw.length < (type.minLength ?? 1)) return undefined;
  return type.parse ? type.parse(raw) : raw;
}

function matchUsage(
  shape: CommandShape,
  operands: readonly string[],
): { operands: readonly unknown[]; options: readonly Token[] } | undefined {
  for (const { args, options } of shape.usages) {
    if (operands.length > args.length) continue;
    const parsed: unknown[] = [];
    let required = args.filter((arg) => !arg.optional).length;
    let index = 0;
    for (const arg of args) {
      if (arg.optional && operands.length - index === required) {
        parsed.push(undefined);
        continue;
      }
      const raw = operands[index++];
      if (typeof raw !== "string") break;
      const value = parseValue(arg, raw);
      if (value === undefined) break;
      parsed.push(value);
      if (!arg.optional) required--;
    }
    if (parsed.length === args.length) return { operands: parsed, options };
  }
  return undefined;
}

export function commandArgs(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
): CommandArgs {
  const { path, flags } = args;
  const shape = path && path !== "daemon" && path !== "skill" ? shapes.get(path) : undefined;
  if (!shape) throw new RpcProtocolError("INVALID_ARGS", "Expected a command path");
  const usage = matchUsage(shape, args.positionals.slice(shape.words.length));
  if (!usage) throw new RpcProtocolError("INVALID_ARGS", `Invalid arguments for ${path}`);
  const { options, operands } = usage;
  for (const name of [...Object.keys(flags.values), ...flags.booleans]) {
    if (!options.some((option) => option.name === name))
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${path} option --${name}`);
  }
  const values: Partial<Record<ValueFlagName, unknown>> = {};
  for (const option of options) {
    if (option.kind !== "value") continue;
    const inherited =
      "env" in option && (!("inheritEnv" in option) || option.inheritEnv(flags))
        ? env[option.env]
        : undefined;
    const raw =
      flags.values[option.name] ??
      (inherited || ("default" in option ? option.default : undefined));
    if (raw === undefined) {
      if ("required" in option && option.required)
        throw new RpcProtocolError("INVALID_ARGS", `Missing required option --${option.name}`);
      continue;
    }
    const value = parseValue(option.value, raw);
    if (value === undefined)
      throw new RpcProtocolError(
        "INVALID_ARGS",
        raw.length === 0
          ? `Invalid ${path} option --${option.name}`
          : `Expected --${option.name} ${option.value.syntax}`,
      );
    if ("duration" in option.value && option.value.duration !== "timeout") {
      const ms = parseDurationMs(raw, option.name);
      if (option.value.duration === "interval" && !Number.isSafeInteger(ms))
        throw new RpcProtocolError("INVALID_ARGS", `Invalid --${option.name} duration`);
    }
    values[option.name] = value;
  }
  const timeoutMs = parseDurationMs(
    typeof values.timeout === "string" ? values.timeout : timeoutOption.default,
    timeoutOption.name,
  );
  if (timeoutMs > MAX_RPC_TIMEOUT_MS)
    throw new RpcProtocolError("INVALID_ARGS", `--timeout must not exceed ${MAX_RPC_TIMEOUT_MS}ms`);
  return { path, operands, values, booleans: flags.booleans, timeoutMs } as CommandArgs;
}

export function snapshotTarget({
  values: { lock, device, app },
}: {
  values: Record<"lock" | "device" | "app", string | undefined>;
}) {
  return {
    ...(lock !== undefined ? { lock } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(app !== undefined ? { app } : {}),
  };
}

export function scriptDefaults(
  values: CommandArgs<"run">["values"],
  env: Record<string, string | undefined>,
) {
  const inherited: Record<string, string | undefined> = {};
  for (const option of commands.lock.options) {
    if ("env" in option) inherited[option.env] = env[option.env];
  }
  for (const option of commands.run.options) {
    if ("env" in option) inherited[option.env] = values[option.name];
  }
  return { timeout: values.timeout, env: inherited };
}

export type ScriptDefaults = ReturnType<typeof scriptDefaults>;

export type ScriptOptions = readonly (Record<string, unknown> | undefined)[];

export function scriptOptions(path: Path, parameters: ScriptOptions) {
  if (parameters.length > 1)
    throw new RpcProtocolError("INVALID_ARGS", `Unexpected argument for ${path}`);
  const [options = {}] = parameters;
  if (typeof options !== "object" || options === null || isProxy(options) || Array.isArray(options))
    throw new RpcProtocolError("INVALID_ARGS", `Expected ${path} options object`);
  const prototype = Object.getPrototypeOf(options);
  if ((prototype !== Object.prototype && prototype !== null) || "then" in options)
    throw new RpcProtocolError("INVALID_ARGS", `Expected plain ${path} options object`);
  // Copy own options once so eval's object rest also includes non-enumerable targets.
  return Object.fromEntries(
    Object.getOwnPropertyNames(options).map((name) => [name, options[name]]),
  );
}

export function scriptArgs(
  path: Path,
  operands: readonly string[],
  options: Record<string, unknown>,
  scope: ScriptDefaults | "local",
) {
  const defaults = scope === "local" ? undefined : scope;
  const values: ParsedFlags["values"] = defaults ? { timeout: defaults.timeout } : {};
  const booleans = new Set<BoolFlagName>();
  const positionals = [path, ...operands];
  if (path === "tree" || commands[path].output.format === "input") values.format = "json";
  if (path === "tree") booleans.add("full");
  for (const [name, value] of Object.entries(options)) {
    if (value === undefined && !(path === "tree" && name === "ref")) continue;
    if (scope === "local" && targetOptions.some((option) => option.name === name))
      throw new RpcProtocolError("INVALID_ARGS", `Unexpected local search option ${name}`);
    if (path === "tree" && (name === "depth" || name === "full" || name === "pretty"))
      throw new RpcProtocolError("INVALID_ARGS", `Unexpected tree option ${name}`);
    if (name === "format" && values.format)
      throw new RpcProtocolError("INVALID_ARGS", "Unexpected format option");
    if (
      ((path === "find" && name === "text") || (path === "tree" && name === "ref")) &&
      typeof value === "string"
    ) {
      positionals.push(value);
      continue;
    }
    const option = shapes.get(path)?.options.find((item) => {
      if (path === "find" && item.name === "class") return name === "className";
      if (path === "find" && item.name === "id") return name === "testId";
      if ("scriptName" in item) return name === item.scriptName;
      return item.name === name;
    });
    if (option?.kind === "value" && typeof value === "string") {
      values[option.name] = value;
    } else if (
      option?.kind === "value" &&
      typeof value === "number" &&
      ("unit" in option.value || option.name === "distance")
    ) {
      values[option.name] = String(value);
    } else if (option?.kind === "flag" && typeof value === "boolean") {
      if (value) booleans.add(option.name);
    } else {
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${path} option ${name}`);
    }
  }
  return commandArgs({ path, flags: { values, booleans }, positionals }, defaults?.env ?? {});
}
