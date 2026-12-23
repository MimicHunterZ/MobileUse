import { DaemonMethod, type LocateParams } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, parseNodeRef, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function parseLocate(args: CommandArgs): LocateParams {
  const target = args.positionals[1];
  if (args.positionals.length !== 2 || target === undefined)
    throw new RpcProtocolError("INVALID_ARGS", "Expected locate @ref");
  return { ...snapshotTarget(args), ref: parseNodeRef(target) };
}

export function locate(callDaemon: CallDaemon, params: LocateParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.LOCATE, params, timeoutMs);
}
