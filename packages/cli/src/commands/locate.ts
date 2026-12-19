import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, parseNodeRef, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function locate(callDaemon: CallDaemon, args: CommandArgs) {
  const target = args.positionals[1];
  if (args.positionals.length !== 2 || !target)
    throw new RpcProtocolError("INVALID_ARGS", "Expected locate @ref");
  return callDaemon(
    DaemonMethod.LOCATE,
    { ...snapshotTarget(args), ref: parseNodeRef(target) },
    args.timeoutMs,
  );
}
