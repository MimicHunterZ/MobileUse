import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, getStringFlag, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function find(callDaemon: CallDaemon, args: CommandArgs) {
  const { positionals, flags, timeoutMs } = args;
  if (positionals.length > 2) {
    throw new RpcProtocolError("INVALID_ARGS", `Unexpected argument: ${positionals[2]}`);
  }
  const text = positionals[1];
  const className = getStringFlag(flags, "class");
  const testId = getStringFlag(flags, "id");
  if (text === undefined && className === undefined && testId === undefined) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "find needs at least one of <text>, --class or --id",
    );
  }
  return callDaemon(
    DaemonMethod.FIND,
    {
      ...snapshotTarget(args),
      ...(text !== undefined ? { text } : {}),
      ...(className !== undefined ? { className } : {}),
      ...(testId !== undefined ? { testId } : {}),
      ...(flags.get("exact") === true ? { exact: true } : {}),
    },
    timeoutMs,
  );
}
