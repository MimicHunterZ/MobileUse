import { getDaemonMetadata, type MusePaths } from "@mimichunterz/mobileuse-mused/client";
import type { InputErrorData } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { commandArgs, parseArgv } from "./argv.ts";
import { callDaemon } from "./call-daemon.ts";
import { daemonRequest } from "./commands/daemon.ts";
import { listApps, listDevices } from "./commands/devices.ts";
import { find } from "./commands/find.ts";
import {
  inputUsage,
  isInputAction,
  parseInput,
  requestInput,
  validateInputFlags,
} from "./commands/input.ts";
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
  ...inputUsage,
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
  let inputFailure: InputErrorData = { delivery: "not_sent" };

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
    const success = (data: CliData) => jsonSuccess(commandName, data, startedAt, pretty);
    const rpc = await connectToDaemon({
      paths: options.paths,
      autoStart: !daemon,
      daemonBinPath: options.daemonBinPath,
    });
    if (!rpc) {
      if (daemon) return success(daemon.offline);
      throw new RpcProtocolError("DISCONNECTED", "Could not connect to mused");
    }
    try {
      if (daemon) return success(await callDaemon(rpc, daemon.method, {}, args.timeoutMs));
      if (input) {
        const data = await requestInput(rpc, input, () => {
          inputFailure = { delivery: "unknown", release: "unknown" };
        });
        return success(data);
      }
      switch (cmd) {
        case "devices":
          return success(await listDevices(rpc, args));
        case "apps":
          return success(await listApps(rpc, args));
        case "lock":
          return success(await acquireLock(rpc, args));
        case "unlock":
          return success(await releaseLock(rpc, args));
        case "locks":
          return success(await listLocks(rpc, args));
        case "tree":
          return await tree(rpc, args, success);
        case "find":
          return success(await find(rpc, args));
        default:
          throw new RpcProtocolError("INVALID_ARGS", `Unknown command: ${cmd}`);
      }
    } finally {
      rpc.close();
    }
  } catch (err) {
    const action = positionals[0];
    if (isInputAction(action)) return jsonFailure(action, err, startedAt, pretty, inputFailure);
    return jsonFailure(commandName, err, startedAt, pretty);
  }
}
