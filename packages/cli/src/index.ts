import { getDaemonMetadata, type MusePaths } from "@mimichunterz/mobileuse-mused/client";
import type {
  AppsListParams,
  EvalParams,
  FindParams,
  InputParams,
  JsonValue,
  LocateParams,
  LockAcquireParams,
  LockReleaseParams,
  TreeGetParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { commandArgs, ParseArgvError, type ParsedArgs, parseArgv } from "./argv.ts";
import { runScript, type Script } from "./code-mode/runner.ts";
import { type DaemonCommandRequest, parseDaemon } from "./commands/daemon.ts";
import { listApps, listDevices, parseApps } from "./commands/devices.ts";
import { EvalRequest, evalNotStartedFailure, parseEval } from "./commands/eval.ts";
import { find, parseFind } from "./commands/find.ts";
import {
  InputRequest,
  inputNotSentFailure,
  inputText,
  isInputAction,
  parseInput,
} from "./commands/input.ts";
import { locate, parseLocate } from "./commands/locate.ts";
import {
  acquireLock,
  listLocks,
  parseAcquireLock,
  parseReleaseLock,
  releaseLock,
} from "./commands/locks.ts";
import { parseRun } from "./commands/run.ts";
import { parseTree, tree } from "./commands/tree.ts";
import { connectExistingDaemon, connectOrStartDaemon } from "./daemon-client.ts";
import { commands } from "./definitions/runtime.ts";
import { renderUsages } from "./help.ts";
import { type CliRunResult, jsonFailure, jsonSuccess } from "./output.ts";

export type { CliRunResult } from "./output.ts";

export const CLI_VERSION = "0.1.0";

export interface CliRunOptions {
  paths?: MusePaths;
  env?: Record<string, string | undefined>;
  daemonBinPath?: string;
}

const helpCommands = Object.entries(commands).flatMap(([path, spec]) => renderUsages(path, spec));

type RemoteCommand =
  | { kind: "eval"; commandName: "eval"; params: EvalParams }
  | { kind: "input"; commandName: InputParams["action"]; params: InputParams }
  | { kind: "devices"; commandName: "devices"; timeoutMs: number }
  | { kind: "apps"; commandName: "apps"; params: AppsListParams; timeoutMs: number }
  | { kind: "lock"; commandName: "lock"; params: LockAcquireParams; timeoutMs: number }
  | { kind: "unlock"; commandName: "unlock"; params: LockReleaseParams; timeoutMs: number }
  | { kind: "locks"; commandName: "locks"; timeoutMs: number }
  | { kind: "tree"; commandName: "tree"; params: TreeGetParams; timeoutMs: number }
  | { kind: "locate"; commandName: "locate"; params: LocateParams; timeoutMs: number }
  | { kind: "find"; commandName: "find"; params: FindParams; timeoutMs: number };

type ParsedCommand =
  | { kind: "version" }
  | { kind: "help" }
  | { kind: "run"; commandName: "run"; script: Script }
  | {
      kind: "daemon";
      commandName: string;
      request: DaemonCommandRequest;
      timeoutMs: number;
    }
  | RemoteCommand;

function toProtocolError(err: unknown): RpcProtocolError {
  return err instanceof RpcProtocolError
    ? err
    : new RpcProtocolError("INTERNAL", err instanceof Error ? err.message : String(err));
}

async function parseCommand(
  parsed: ParsedArgs,
  env: Record<string, string | undefined>,
  startedAt: number,
): Promise<ParsedCommand> {
  const { flags } = parsed;
  if (flags.booleans.has("version")) return { kind: "version" };
  if (parsed.path === undefined || flags.booleans.has("help")) return { kind: "help" };
  if (parsed.path === "daemon")
    throw new RpcProtocolError("INVALID_ARGS", "Expected a daemon subcommand");

  const args = commandArgs(parsed, env);
  const { timeoutMs, path } = args;
  switch (path) {
    case "daemon status":
    case "daemon stop":
      return { kind: "daemon", commandName: path, request: parseDaemon(path), timeoutMs };
    case "run":
      return { kind: path, commandName: path, script: await parseRun(args) };
    case "eval":
      return { kind: path, commandName: path, params: await parseEval(args, startedAt) };
    case "devices":
      return { kind: path, commandName: path, timeoutMs };
    case "locks":
      return { kind: path, commandName: path, timeoutMs };
    case "apps":
      return { kind: path, commandName: path, params: parseApps(args), timeoutMs };
    case "lock":
      return { kind: path, commandName: path, params: parseAcquireLock(args), timeoutMs };
    case "unlock":
      return { kind: path, commandName: path, params: parseReleaseLock(args), timeoutMs };
    case "tree":
      return { kind: path, commandName: path, params: parseTree(args), timeoutMs };
    case "locate":
      return { kind: path, commandName: path, params: parseLocate(args), timeoutMs };
    case "find":
      return { kind: path, commandName: path, params: parseFind(args), timeoutMs };
    default:
      return { kind: "input", commandName: path, params: parseInput(args, startedAt) };
  }
}

export async function runCli(
  argv: readonly string[],
  options: CliRunOptions = {},
): Promise<CliRunResult> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  let commandName = "muse";
  let pretty = argv.includes("--pretty");

  try {
    const parsed = parseArgv(argv);
    commandName = parsed.path ?? commandName;
    pretty = parsed.flags.booleans.has("pretty");
    const command = await parseCommand(parsed, env, startedAt);

    if (command.kind === "version") {
      const daemon = getDaemonMetadata();
      return jsonSuccess(
        "version",
        { cli: CLI_VERSION, daemon: daemon.version, protocol: daemon.protocol },
        startedAt,
        pretty,
      );
    }
    if (command.kind === "help") {
      return jsonSuccess("help", { commands: helpCommands }, startedAt, pretty);
    }

    const success = (data: JsonValue) => jsonSuccess(command.commandName, data, startedAt, pretty);

    if (command.kind === "run") return success(await runScript(command.script));
    if (command.kind === "daemon") {
      const client = await connectExistingDaemon(options.paths);
      if (!client) return success(command.request.offline);
      try {
        return success(await client.call(command.request.method, {}, command.timeoutMs));
      } finally {
        client.close();
      }
    }

    const { paths, daemonBinPath } = options;
    const client = await connectOrStartDaemon({
      ...(paths && { paths }),
      ...(daemonBinPath !== undefined && { daemonBinPath }),
    });
    try {
      switch (command.kind) {
        case "eval": {
          const evalRequest = new EvalRequest();
          try {
            return success(await evalRequest.send(client.call, command.params));
          } catch (err) {
            return jsonFailure(
              command.commandName,
              evalRequest.failure(toProtocolError(err)),
              startedAt,
              pretty,
            );
          }
        }
        case "input": {
          const inputRequest = new InputRequest();
          try {
            const data = await inputRequest.send(client.call, command.params);
            if (command.params.format === "json") return success(data);
            return { exitCode: 0, stdout: inputText(command.params, data) };
          } catch (err) {
            return jsonFailure(
              command.commandName,
              inputRequest.failure(toProtocolError(err), command.commandName),
              startedAt,
              pretty,
            );
          }
        }
        case "devices":
          return success(await listDevices(client.call, command.timeoutMs));
        case "apps":
          return success(await listApps(client.call, command.params, command.timeoutMs));
        case "lock":
          return success(await acquireLock(client.call, command.params, command.timeoutMs));
        case "unlock":
          return success(await releaseLock(client.call, command.params, command.timeoutMs));
        case "locks":
          return success(await listLocks(client.call, command.timeoutMs));
        case "tree":
          return await tree(client.call, command.params, command.timeoutMs, success);
        case "locate":
          return success(await locate(client.call, command.params, command.timeoutMs));
        case "find":
          return success(await find(client.call, command.params, command.timeoutMs));
      }
    } finally {
      client.close();
    }
  } catch (err) {
    const error = toProtocolError(err);
    if (err instanceof ParseArgvError && err.command !== undefined) commandName = err.command;
    if (commandName === "eval") {
      return jsonFailure(commandName, evalNotStartedFailure(error), startedAt, pretty);
    }
    if (isInputAction(commandName)) {
      return jsonFailure(commandName, inputNotSentFailure(error), startedAt, pretty);
    }
    return jsonFailure(commandName, error, startedAt, pretty);
  }
}
