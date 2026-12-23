import { DaemonMethod, type FindParams } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function parseFind(args: CommandArgs): FindParams {
  const { positionals, flags } = args;
  if (positionals.length > 2) {
    throw new RpcProtocolError("INVALID_ARGS", `Unexpected argument: ${positionals[2]}`);
  }
  const text = positionals[1];
  const className = flags.values.class;
  const testId = flags.values.id;
  if (text === undefined && className === undefined && testId === undefined) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "find needs at least one of <text>, --class or --id",
    );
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
