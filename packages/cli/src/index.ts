import { getDaemonMetadata, type MusePaths } from "@mimichunterz/mobileuse-mused/client";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { commandArgs, parseArgv } from "./argv.ts";
import { daemonRequest } from "./commands/daemon.ts";
import { listApps, listDevices } from "./commands/devices.ts";
import { EvalRequest, evalUsage, parseEval } from "./commands/eval.ts";
import { find } from "./commands/find.ts";
import {
  InputRequest,
  inputText,
  inputUsage,
  isInputAction,
  parseInput,
  validateInputFlags,
} from "./commands/input.ts";
import { locate } from "./commands/locate.ts";
import { acquireLock, listLocks, releaseLock } from "./commands/locks.ts";
import { tree } from "./commands/tree.ts";
import { connectToDaemon } from "./daemon-client.ts";
import { type CliData, type CliRunResult, jsonFailure, jsonSuccess } from "./output.ts";

export type { CliRunResult } from "./output.ts";

export const CLI_VERSION = "0.1.0";

export interface CliRunOptions {
  paths?: MusePaths;
  env?: Record<string, string | undefined>;
  daemonBinPath?: string;
}

const commands = [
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
  "find [text] [--class C] [--id ID] [--exact]",
];

export async function runCli(
  argv: readonly string[],
  options: CliRunOptions = {},
): Promise<CliRunResult> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  let commandName = "muse";
  let pretty = argv.includes("--pretty");
  const positionals: string[] = [];
  const evalRequest = new EvalRequest();
  const inputRequest = new InputRequest();

  try {
    const parsed = parseArgv(argv, positionals);
    validateInputFlags(parsed);
    const { flags } = parsed;
    pretty = flags.get("pretty") === true;
    if (flags.get("version") === true) {
      const daemon = getDaemonMetadata();
      return jsonSuccess(
        "version",
        { cli: CLI_VERSION, daemon: daemon.version, protocol: daemon.protocol },
        startedAt,
        pretty,
      );
    }
    const cmd = positionals[0];
    if (!cmd || flags.get("help") === true) {
      return jsonSuccess("help", { commands }, startedAt, pretty);
    }

    commandName = cmd;
    const args = commandArgs(parsed, env);
    if (cmd === "daemon" && positionals[1]) commandName = `daemon ${positionals[1]}`;
    const daemon = cmd === "daemon" ? daemonRequest(positionals[1]) : undefined;
    const input = isInputAction(cmd) ? parseInput(cmd, args, startedAt) : undefined;
    const evaluation = cmd === "eval" ? await parseEval(args, startedAt) : undefined;
    const success = (data: CliData) => jsonSuccess(commandName, data, startedAt, pretty);
    const { paths, daemonBinPath } = options;
    const client = await connectToDaemon({
      ...(paths && { paths }),
      autoStart: !daemon,
      ...(daemonBinPath !== undefined && { daemonBinPath }),
    });
    if (!client) {
      if (daemon) return success(daemon.offline);
      throw new RpcProtocolError("DISCONNECTED", "Could not connect to mused");
    }
    try {
      if (daemon) return success(await client.call(daemon.method, {}, args.timeoutMs));
      if (evaluation) return success(await evalRequest.send(client.call, evaluation));
      if (input) {
        const data = await inputRequest.send(client.call, input);
        if (input.format === "json") return success(data);
        return { exitCode: 0, stdout: inputText(input, data) };
      }
      switch (cmd) {
        case "devices":
          return success(await listDevices(client.call, args));
        case "apps":
          return success(await listApps(client.call, args));
        case "lock":
          return success(await acquireLock(client.call, args));
        case "unlock":
          return success(await releaseLock(client.call, args));
        case "locks":
          return success(await listLocks(client.call, args));
        case "tree":
          return await tree(client.call, args, success);
        case "locate":
          return success(await locate(client.call, args));
        case "find":
          return success(await find(client.call, args));
        default:
          throw new RpcProtocolError("INVALID_ARGS", `Unknown command: ${cmd}`);
      }
    } finally {
      client.close();
    }
  } catch (err) {
    const error =
      err instanceof RpcProtocolError
        ? err
        : new RpcProtocolError("INTERNAL", err instanceof Error ? err.message : String(err));
    const action = positionals[0];
    if (action === "eval")
      return jsonFailure(action, evalRequest.failure(error), startedAt, pretty);
    if (isInputAction(action))
      return jsonFailure(action, inputRequest.failure(error, action), startedAt, pretty);
    return jsonFailure(commandName, error, startedAt, pretty);
  }
}
