import { isProxy } from "node:util/types";
import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { prettyOption, queryOptions, targetOptions, timeoutOption } from "./definitions/options.ts";
import { commands, inputActions } from "./definitions/runtime.ts";
import { commandOptions, type Usage, type ValueType } from "./definitions/types.ts";

type Path = keyof typeof commands;
type CommandGroup<P = Path> = P extends `${infer Group} ${string}` ? Group : never;

type Spec = (typeof commands)[Path];
type Token =
  | (typeof queryOptions)[number]
  | Spec["options"][number]
  | Spec["usages"][number]["options"][number];
type ValueFlagName = Extract<Token, { kind: "value" }>["name"];
type BoolFlagName = Extract<Token, { kind: "flag" }>["name"];

interface ParsedFlags {
  readonly values: Partial<Record<ValueFlagName, string | string[]>>;
  readonly booleans: ReadonlySet<BoolFlagName>;
}

export interface ParsedArgs {
  readonly path: Path | CommandGroup | undefined;
  readonly positionals: readonly string[];
  readonly flags: ParsedFlags;
}

type ParsedValue<T> = T extends { parse(raw: string): infer V } ? Exclude<V, undefined> : string;
type Operands<A extends Usage["args"]> = {
  [I in keyof A]: A[I] extends { optional: true }
    ? ParsedValue<A[I]> | undefined
    : ParsedValue<A[I]>;
};
type Options<S extends Spec> = Exclude<
  S["options"][number] | S["usages"][number]["options"][number],
  { name: "pretty" } | (S extends typeof commands.run ? never : { name: "timeout" })
>;
type ParsedOption<O> = O extends { value: infer V }
  ? O extends { multiple: true }
    ? ParsedValue<V>[]
    : ParsedValue<V>
  : true;
type Values<S extends Spec> = {
  [O in Extract<Options<S>, { default: string }> as O["name"]]: ParsedOption<O>;
} & {
  [O in Exclude<Options<S>, { default: string }> as O["name"]]?: ParsedOption<O>;
};

export type CommandArgs<P extends Path = Path> = {
  [K in P]: {
    readonly path: K;
    readonly operands: Operands<(typeof commands)[K]["usages"][number]["args"]>;
    readonly values: Values<(typeof commands)[K]>;
    readonly timeoutMs: number;
  };
}[P];

export class ParseArgvError extends RpcProtocolError {
  readonly command: string | undefined;
  readonly timeout: string | undefined;

  constructor(message: string, command: string | undefined, timeout?: string) {
    super("INVALID_ARGS", message);
    this.command = command;
    this.timeout = timeout;
  }
}

interface CommandShape {
  words: string[];
  maxArgs: number;
  options: readonly Token[];
  usages: readonly { args: Usage["args"]; options: readonly Token[] }[];
}

const shapes = new Map<Path, CommandShape>();
const groups = new Map<string, string[]>();
for (const path of Object.keys(commands) as Path[]) {
  const spec = commands[path];
  const words = path.split(" ");
  const [group, subcommand] = words;
  if (group && subcommand) groups.set(group, [...(groups.get(group) ?? []), subcommand]);
  shapes.set(path, {
    words,
    maxArgs: Math.max(...spec.usages.map((usage) => usage.args.length)),
    options: commandOptions(spec),
    usages: spec.usages.map(({ args, options }) => ({
      args,
      options: [...spec.options, ...options],
    })),
  });
}

function isCommandGroup(path: string): path is CommandGroup {
  return groups.has(path);
}

function commandShape(path: ParsedArgs["path"]) {
  return path && !isCommandGroup(path) ? shapes.get(path) : undefined;
}

const tokens = new Map<string, Token>();
function register(option: Token) {
  tokens.set(`--${option.name}`, option);
  if ("alias" in option) tokens.set(option.alias, option);
}
for (const option of queryOptions) register(option);
for (const shape of shapes.values()) for (const option of shape.options) register(option);

function commandPath(positionals: readonly string[]) {
  for (const [path, shape] of shapes) {
    if (shape.words.every((word, index) => positionals[index] === word)) return path;
  }
  const [first] = positionals;
  if (positionals.length === 1 && first && isCommandGroup(first)) return first;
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
  const repeated = new Map<string, string>();
  let invalid: ParseArgvError | undefined;
  function fail(message: string) {
    invalid ??= new ParseArgvError(message, commandPath(positionals));
  }

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === undefined) continue;
    if (
      token === "--" &&
      (positionals[0] === "eval" || positionals[0] === "type" || positionals[0] === "fill")
    ) {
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
    if (!option) {
      fail(`Unknown option: ${name}`);
      continue;
    }
    if (explicit.has(option.name)) repeated.set(option.name, name);
    explicit.add(option.name);
    if (option.kind === "flag") {
      if (inline) fail(`Flag ${name} does not accept a value`);
      booleans.add(option.name);
      continue;
    }
    const value = inline ? token.slice(name.length + 1) : argv[i + 1];
    if (
      value === undefined ||
      (!inline && (value.startsWith("--") || tokens.has(optionName(value))))
    ) {
      fail(`Missing value for option ${name}`);
      continue;
    }
    if (!inline) i++;
    const previous = values[option.name];
    if (Array.isArray(previous)) previous.push(value);
    else values[option.name] = previous === undefined ? value : [previous, value];
  }

  const path = commandPath(positionals);
  const invalidArgs = (message: string) =>
    new ParseArgvError(
      message,
      path,
      typeof values.timeout === "string" && !repeated.has("timeout") ? values.timeout : undefined,
    );
  if (invalid)
    throw path && (path === "logs" || inputActions.has(path))
      ? invalidArgs(invalid.message)
      : invalid;
  if (!path && positionals[0] !== undefined) {
    const command = positionals[0];
    const subcommand = positionals[1];
    const choices = groups.get(command);
    if (subcommand !== undefined && choices) {
      throw new ParseArgvError(
        `Unknown ${command} subcommand "${subcommand}": expected ${choices.join(" or ")}`,
        subcommand ? `${command} ${subcommand}` : command,
      );
    }
    throw new ParseArgvError(`Unknown command: ${command}`, command);
  }
  const shape = commandShape(path);
  const allowed = [...queryOptions, ...(shape?.options ?? [prettyOption])];
  for (const [key, name] of repeated) {
    if (!allowed.some((option) => option.name === key && "multiple" in option && option.multiple))
      throw invalidArgs(`Repeated option: ${name}`);
  }
  for (const name of explicit) {
    if (!allowed.some((option) => option.name === name))
      throw invalidArgs(`Invalid ${path ?? "global"} option --${name}`);
  }
  if (shape) {
    const extra = positionals[shape.words.length + shape.maxArgs];
    if (extra !== undefined) throw invalidArgs(`Unexpected argument: ${extra}`);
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

function commandTimeoutMs(raw: unknown) {
  const timeoutMs = parseDurationMs(
    typeof raw === "string" ? raw : timeoutOption.default,
    timeoutOption.name,
  );
  if (timeoutMs > MAX_RPC_TIMEOUT_MS)
    throw new RpcProtocolError("INVALID_ARGS", `--timeout must not exceed ${MAX_RPC_TIMEOUT_MS}ms`);
  return timeoutMs;
}

export function diagnosticTimeoutMs(raw: string | string[] | undefined) {
  try {
    return commandTimeoutMs(raw);
  } catch (error) {
    // Invalid timeout syntax must not replace the original argument error.
    if (!(error instanceof RpcProtocolError) || error.code !== "INVALID_ARGS") throw error;
    return commandTimeoutMs(undefined);
  }
}

export function commandArgs(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
): CommandArgs {
  const { path, flags } = args;
  const shape = commandShape(path);
  if (!shape)
    throw new RpcProtocolError(
      "INVALID_ARGS",
      path ? `Expected a ${path} subcommand` : "Expected a command path",
    );
  const usage = matchUsage(shape, args.positionals.slice(shape.words.length));
  if (!usage) throw new RpcProtocolError("INVALID_ARGS", `Invalid arguments for ${path}`);
  const { options, operands } = usage;
  for (const name of [...Object.keys(flags.values), ...flags.booleans]) {
    if (!options.some((option) => option.name === name))
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${path} option --${name}`);
  }
  const values: Partial<Record<Token["name"], unknown>> = {};
  for (const option of options) {
    if (option.kind === "flag") {
      if (option.name !== "pretty" && flags.booleans.has(option.name)) values[option.name] = true;
      continue;
    }
    const inherited = "env" in option ? env[option.env] : undefined;
    const raw =
      flags.values[option.name] ??
      (inherited || ("default" in option ? option.default : undefined));
    if (raw === undefined) continue;
    const parse = (item: string) => {
      const value = parseValue(option.value, item);
      if (value === undefined)
        throw new RpcProtocolError(
          "INVALID_ARGS",
          item.length === 0
            ? `Invalid ${path} option --${option.name}`
            : `Expected --${option.name} ${option.value.syntax}`,
        );
      if ("duration" in option.value && option.value.duration === "ttl")
        parseDurationMs(item, option.name);
      return value;
    };
    if ("multiple" in option) values[option.name] = (Array.isArray(raw) ? raw : [raw]).map(parse);
    else if (typeof raw === "string") values[option.name] = parse(raw);
    else throw new RpcProtocolError("INVALID_ARGS", `Repeated option: --${option.name}`);
  }
  const timeoutMs = commandTimeoutMs(values.timeout);
  if (path !== "run") delete values.timeout;
  return { path, operands, values, timeoutMs } as CommandArgs;
}

export type ScriptOptions = readonly (Record<string, unknown> | undefined)[];

export function scriptOptions(path: string, parameters: readonly unknown[]) {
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
    Object.getOwnPropertyNames(options).map((name) => [name, Reflect.get(options, name)]),
  );
}

type ScriptScope = { timeout: string } & Partial<
  Record<keyof CommandArgs<"run">["values"], string | undefined>
>;

export function scriptArgs(
  path: Path,
  operands: readonly string[],
  options: Record<string, unknown>,
  scope: ScriptScope | "local",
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
      return item.name === name;
    });
    if (option?.kind === "value" && "multiple" in option) {
      const entries = Array.isArray(value) ? Array.from(value) : [value];
      const numeric = "numeric" in option.value;
      if (
        !entries.length ||
        entries.some((item) => typeof item !== "string" && !(numeric && typeof item === "number"))
      )
        throw new RpcProtocolError("INVALID_ARGS", `Invalid ${path} option ${name}`);
      values[option.name] = entries.map(String);
    } else if (option?.kind === "value" && typeof value === "string") {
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
  return commandArgs(
    { path, flags: { values, booleans }, positionals },
    {
      MOBILEUSE_DEVICE: defaults?.device,
      MOBILEUSE_APP: defaults?.app,
      MOBILEUSE_LOCK: defaults?.lock,
    },
  );
}
