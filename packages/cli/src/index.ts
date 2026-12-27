import { getDaemonMetadata, type MobileUsePaths } from "@mimichunterz/mobileuse-daemon/client";
import { DaemonMethod, type JsonValue } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import {
  commandArgs,
  diagnosticTimeoutMs,
  ParseArgvError,
  type ParsedArgs,
  parseArgv,
} from "./argv.ts";
import { runScript } from "./code-mode/runner.ts";
import { inputText } from "./commands/input.ts";
import { parseRun } from "./commands/run.ts";
import { connectExistingDaemon } from "./daemon-client.ts";
import { commands } from "./definitions/runtime.ts";
import { beforeSendFailure, CommandSession, toProtocolError } from "./execute.ts";
import { renderUsages } from "./help.ts";
import { monitorLogPipe } from "./log-pipe.ts";
import { type CliRunResult, jsonFailure, jsonSuccess, scriptSuccess } from "./output.ts";
import { installSkill } from "./skill.ts";
import { CLI_VERSION } from "./version.ts";

export type { CliRunResult } from "./output.ts";
export { CLI_VERSION };

export interface CliRunOptions {
  paths?: MobileUsePaths;
  env?: Record<string, string | undefined>;
  daemonBinPath?: string;
}

const helpCommands = Object.entries(commands).flatMap(([path, spec]) => renderUsages(path, spec));

export async function runCli(
  argv: readonly string[],
  options: CliRunOptions = {},
): Promise<CliRunResult> {
  const startedAt = Date.now();
  const env = options.env ?? process.env;
  let commandName = "mobileuse";
  let parsed: ParsedArgs | undefined;
  let pretty = argv.includes("--pretty");

  try {
    parsed = parseArgv(argv);
    commandName = parsed.path ?? commandName;
    pretty = parsed.flags.booleans.has("pretty");

    if (parsed.flags.booleans.has("version")) {
      const daemon = getDaemonMetadata();
      return jsonSuccess(
        "version",
        { cli: CLI_VERSION, daemon: daemon.version, protocol: daemon.protocol },
        startedAt,
        pretty,
      );
    }
    if (parsed.path === undefined || parsed.flags.booleans.has("help")) {
      return jsonSuccess("help", { commands: helpCommands }, startedAt, pretty);
    }

    if (parsed.path === "daemon" || parsed.path === "skill")
      throw new RpcProtocolError("INVALID_ARGS", `Expected a ${parsed.path} subcommand`);

    const args = commandArgs(parsed, env);
    const success = (data: JsonValue) => jsonSuccess(args.path, data, startedAt, pretty);
    if (args.path === "skill install") return success(installSkill(args.values.dir));
    if (args.path === "daemon status" || args.path === "daemon stop") {
      const method =
        args.path === "daemon status" ? DaemonMethod.DAEMON_STATUS : DaemonMethod.DAEMON_STOP;
      const client = await connectExistingDaemon(options.paths);
      if (!client) return success(commands[args.path].output.offline);
      try {
        return success(await client.call(method, {}, args.timeoutMs));
      } finally {
        client.close();
      }
    }

    const { paths, daemonBinPath } = options;
    const connection = {
      ...(paths && { paths }),
      ...(daemonBinPath !== undefined && { daemonBinPath }),
    };
    if (args.path === "run") {
      const json = await runScript({
        ...(await parseRun(args)),
        defaults: args.values,
        connection,
        pretty,
      });
      return scriptSuccess(json, startedAt, pretty);
    }

    const session = new CommandSession(connection);
    let pipeError: NodeJS.ErrnoException | undefined;
    const stop = (error: NodeJS.ErrnoException) => {
      pipeError ??= error;
      session.close();
    };
    using pipe = args.path === "logs" ? monitorLogPipe(stop) : undefined;
    try {
      const result = await session.execute(args, startedAt, undefined, pipe?.consume);
      if (result.path === "logs") return { exitCode: 0, stdout: "" };
      if (result.path === "tree") {
        if ("text" in result.data) return { exitCode: 0, stdout: result.data.text };
        if ("yaml" in result.data) return { exitCode: 0, stdout: result.data.yaml };
      }
      if (result.params !== undefined && result.params.format !== "json") {
        return { exitCode: 0, stdout: inputText(result.params, result.data) };
      }
      return success(result.data);
    } catch (err) {
      if (pipeError?.code === "EPIPE") return { exitCode: 0, stdout: "" };
      return jsonFailure(
        commandName,
        toProtocolError(pipeError ?? err),
        startedAt,
        pretty,
        args.timeoutMs,
      );
    } finally {
      session.close();
    }
  } catch (err) {
    if (err instanceof ParseArgvError && err.command !== undefined) commandName = err.command;
    const timeout = err instanceof ParseArgvError ? err.timeout : parsed?.flags.values.timeout;
    return jsonFailure(
      commandName,
      beforeSendFailure(commandName, err),
      startedAt,
      pretty,
      diagnosticTimeoutMs(timeout),
    );
  }
}
