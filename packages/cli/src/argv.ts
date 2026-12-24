import { parseDurationMs } from "@mimichunterz/mobileuse-mused/client";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { prettyOption, queryOptions, timeoutOption } from "./definitions/options.ts";
import { commands } from "./definitions/runtime.ts";
import { nodeRef } from "./definitions/targets.ts";
import { commandOptions, type Usage } from "./definitions/types.ts";

type Spec = (typeof commands)[keyof typeof commands];
type Token =
  | (typeof queryOptions)[number]
  | Spec["options"][number]
  | Spec["usages"][number]["options"][number];
export type ValueFlagName = Extract<Token, { kind: "value" }>["name"];
type BoolFlagName = Extract<Token, { kind: "flag" }>["name"];

export interface ParsedFlags {
  readonly values: Partial<Record<ValueFlagName, string>>;
  readonly booleans: ReadonlySet<BoolFlagName>;
}

export interface ParsedArgs {
  readonly path: keyof typeof commands | "daemon" | undefined;
  readonly positionals: readonly string[];
  readonly flags: ParsedFlags;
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

interface CommandShape {
  words: string[];
  maxArgs: number;
  options: readonly Token[];
  usages: readonly { args: Usage["args"]; options: readonly Token[] }[];
}

const shapes = new Map<keyof typeof commands, CommandShape>();
for (const path of Object.keys(commands) as (keyof typeof commands)[]) {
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
  for (const [path, shape] of shapes) {
    if (shape.words.every((word, index) => positionals[index] === word)) return path;
  }
  if (positionals.length === 1 && positionals[0] === "daemon") return "daemon";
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
  if (!path && positionals[0] !== undefined)
    throw new ParseArgvError(`Unknown command: ${positionals[0]}`, positionals[0]);
  const shape = path && path !== "daemon" ? shapes.get(path) : undefined;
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

function matchesUsage(args: Usage["args"], operands: readonly string[]) {
  if (operands.length > args.length) return false;
  let required = args.filter((arg) => !arg.optional).length;
  let index = 0;
  for (const arg of args) {
    if (arg.optional && operands.length - index === required) continue;
    const raw = operands[index++];
    if (raw === undefined || raw.length < (arg.minLength ?? 1)) return false;
    if (arg.parse && arg.parse(raw) === undefined) return false;
    if (!arg.optional) required--;
  }
  return index === operands.length;
}

export function commandArgs(
  args: ParsedArgs,
  env: Record<string, string | undefined>,
): CommandArgs {
  const values = { ...args.flags.values };
  const { path } = args;
  const shape = path && path !== "daemon" ? shapes.get(path) : undefined;
  if (!shape || !path) throw new RpcProtocolError("INVALID_ARGS", "Expected a command path");
  const operands = args.positionals.slice(shape.words.length);
  const usage = shape.usages.find((usage) => matchesUsage(usage.args, operands));
  if (!usage) throw new RpcProtocolError("INVALID_ARGS", `Invalid arguments for ${path}`);
  const { options } = usage;
  for (const name of [...Object.keys(values), ...args.flags.booleans]) {
    if (!options.some((option) => option.name === name))
      throw new RpcProtocolError("INVALID_ARGS", `Invalid ${path} option --${name}`);
  }
  for (const option of options) {
    if (option.kind !== "value") continue;
    const explicit = values[option.name];
    if (explicit !== undefined) {
      if ("duration" in option.value && option.value.duration === "ttl") {
        parseDurationMs(explicit, option.name);
      }
      const minLength = "minLength" in option.value ? option.value.minLength : 1;
      if (explicit.length < minLength)
        throw new RpcProtocolError("INVALID_ARGS", `Invalid ${path} option --${option.name}`);
      continue;
    }
    const inherited = "env" in option ? env[option.env] : undefined;
    if (inherited) values[option.name] = inherited;
    else if ("default" in option) values[option.name] = option.default;
  }
  const timeoutMs = parseDurationMs(values.timeout ?? timeoutOption.default, timeoutOption.name);
  if (timeoutMs > MAX_RPC_TIMEOUT_MS)
    throw new RpcProtocolError("INVALID_ARGS", `--timeout must not exceed ${MAX_RPC_TIMEOUT_MS}ms`);
  return {
    ...args,
    flags: { ...args.flags, values },
    device: values.device,
    app: values.app,
    lock: values.lock,
    timeoutMs,
  };
}

export function snapshotTarget({ lock, device, app }: CommandArgs) {
  return {
    ...(lock !== undefined ? { lock } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(app !== undefined ? { app } : {}),
  };
}

export function parseValue<T>(
  type: { syntax: string; parse: (raw: string) => T | undefined },
  raw: string | undefined,
): T {
  const value = raw === undefined ? undefined : type.parse(raw);
  if (value === undefined) throw new RpcProtocolError("INVALID_ARGS", `Expected ${type.syntax}`);
  return value;
}

export function parseNodeRef(raw: string): number {
  return parseValue(nodeRef, raw);
}
