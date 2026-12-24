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
import { commandArgs, ParseArgvError, parseArgv } from "./argv.ts";
import { type DaemonCommandRequest, parseDaemon } from "./commands/daemon.ts";
import { listApps, listDevices, parseApps } from "./commands/devices.ts";
import { EvalRequest, evalNotStartedFailure, evalUsage, parseEval } from "./commands/eval.ts";
import { find, parseFind } from "./commands/find.ts";
import {
  InputRequest,
  inputNotSentFailure,
  inputText,
  inputUsage,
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
import { parseTree, tree } from "./commands/tree.ts";
import { connectExistingDaemon, connectOrStartDaemon } from "./daemon-client.ts";
import { commands } from "./definitions/commands.ts";
import { renderUsages } from "./help.ts";
import { type CliRunResult, jsonFailure, jsonSuccess } from "./output.ts";

export type { CliRunResult } from "./output.ts";

export const CLI_VERSION = "0.1.0";

export interface CliRunOptions {
  paths?: MusePaths;
  env?: Record<string, string | undefined>;
  daemonBinPath?: string;
}

const helpCommands = [
  "daemon status",
  "daemon stop",
  "devices",
  "apps",
  "lock [--ttl 10m] [--note <text>]",
  "unlock [--force]",
  "locks",
  "tree [@ref] [--full] [--depth N] [--format yaml|json|text]",
  "locate @ref",
  evalUsage,
  ...inputUsage.map((usage) => `${usage} [--format text|json]`),
  ...Object.entries(commands).flatMap(([path, spec]) => renderUsages(path, spec)),
];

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
  | { kind: "version"; pretty: boolean }
  | { kind: "help"; pretty: boolean }
  | {
      kind: "daemon";
      commandName: string;
      request: DaemonCommandRequest;
      timeoutMs: number;
      pretty: boolean;
    }
  | (RemoteCommand & { pretty: boolean });

function toProtocolError(err: unknown): RpcProtocolError {
  return err instanceof RpcProtocolError
    ? err
    : new RpcProtocolError("INTERNAL", err instanceof Error ? err.message : String(err));
}

async function parseCommand(
  argv: readonly string[],
  env: Record<string, string | undefined>,
  startedAt: number,
  onContext: (ctx: { action?: string; commandName?: string; pretty?: boolean }) => void,
): Promise<ParsedCommand> {
  const parsed = parseArgv(argv);
  const { flags, positionals } = parsed;
  const action = positionals[0];
  const pretty = flags.booleans.has("pretty");
  onContext({ ...(action !== undefined && { action }), pretty });
  if (flags.booleans.has("version")) {
    return { kind: "version", pretty };
  }
  if (!action || flags.booleans.has("help")) {
    return { kind: "help", pretty };
  }

  const commandName = action === "daemon" && positionals[1] ? `daemon ${positionals[1]}` : action;
  onContext({ commandName });
  const args = commandArgs(parsed, env);

  if (action === "daemon") {
    return {
      kind: "daemon",
      commandName,
      request: parseDaemon(positionals[1]),
      timeoutMs: args.timeoutMs,
      pretty,
    };
  }
  if (action === "eval") {
    return {
      kind: "eval",
      commandName: "eval",
      params: await parseEval(args, startedAt),
      pretty,
    };
  }
  if (isInputAction(action)) {
    return {
      kind: "input",
      commandName: action,
      params: parseInput(action, args, startedAt),
      pretty,
    };
  }
  switch (action) {
    case "devices":
      return { kind: "devices", commandName: "devices", timeoutMs: args.timeoutMs, pretty };
    case "apps":
      return {
        kind: "apps",
        commandName: "apps",
        params: parseApps(args),
        timeoutMs: args.timeoutMs,
        pretty,
      };
    case "lock":
      return {
        kind: "lock",
        commandName: "lock",
        params: parseAcquireLock(args),
        timeoutMs: args.timeoutMs,
        pretty,
      };
    case "unlock":
      return {
        kind: "unlock",
        commandName: "unlock",
        params: parseReleaseLock(args),
        timeoutMs: args.timeoutMs,
        pretty,
      };
    case "locks":
      return { kind: "locks", commandName: "locks", timeoutMs: args.timeoutMs, pretty };
    case "tree":
      return {
        kind: "tree",
        commandName: "tree",
        params: parseTree(args),
        timeoutMs: args.timeoutMs,
        pretty,
      };
    case "locate":
      return {
        kind: "locate",
        commandName: "locate",
        params: parseLocate(args),
        timeoutMs: args.timeoutMs,
        pretty,
      };
    case "find":
      return {
        kind: "find",
        commandName: "find",
        params: parseFind(args),
        timeoutMs: args.timeoutMs,
        pretty,
      };
    default:
      throw new RpcProtocolError("INVALID_ARGS", `Unknown command: ${action}`);
  }
}

export async function runCli(
  argv: readonly string[],
  options: CliRunOptions = {},
): Promise<CliRunResult> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  let action: string | undefined;
  let commandName = "muse";
  let pretty = argv.includes("--pretty");

  try {
    const command = await parseCommand(argv, env, startedAt, (ctx) => {
      if (ctx.action !== undefined) action = ctx.action;
      if (ctx.commandName !== undefined) commandName = ctx.commandName;
      if (ctx.pretty !== undefined) pretty = ctx.pretty;
    });

    if (command.kind === "version") {
      const daemon = getDaemonMetadata();
      return jsonSuccess(
        "version",
        { cli: CLI_VERSION, daemon: daemon.version, protocol: daemon.protocol },
        startedAt,
        command.pretty,
      );
    }
    if (command.kind === "help") {
      return jsonSuccess("help", { commands: helpCommands }, startedAt, command.pretty);
    }

    const success = (data: JsonValue) =>
      jsonSuccess(command.commandName, data, startedAt, command.pretty);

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
              command.pretty,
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
              command.pretty,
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
    const failedAction = err instanceof ParseArgvError ? err.command : action;
    if (failedAction === "eval") {
      return jsonFailure(failedAction, evalNotStartedFailure(error), startedAt, pretty);
    }
    if (isInputAction(failedAction)) {
      return jsonFailure(failedAction, inputNotSentFailure(error), startedAt, pretty);
    }
    return jsonFailure(
      err instanceof ParseArgvError ? (err.command ?? commandName) : commandName,
      error,
      startedAt,
      pretty,
    );
  }
}
