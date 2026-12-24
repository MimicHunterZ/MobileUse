import { DaemonMethod, type FindParams } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";
import { commands } from "../definitions/commands.ts";

export function parseFind(args: CommandArgs): FindParams {
  const { positionals, flags } = args;
  const text = positionals[1];
  const className = flags.values.class;
  const testId = flags.values.id;
  if (text === undefined && className === undefined && testId === undefined) {
    throw new RpcProtocolError("INVALID_ARGS", commands.find.constraints[0]);
  }
  return {
    ...snapshotTarget(args),
    ...(text !== undefined ? { text } : {}),
    ...(className !== undefined ? { className } : {}),
    ...(testId !== undefined ? { testId } : {}),
    ...(flags.booleans.has("exact") ? { exact: true } : {}),
  };
}

export function find(callDaemon: CallDaemon, params: FindParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.FIND, params, timeoutMs);
}
