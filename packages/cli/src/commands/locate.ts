import { DaemonMethod, type LocateParams } from "@mimichunterz/mobileuse-protocol";
import { type CommandArgs, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function parseLocate(args: CommandArgs<"locate">): LocateParams {
  const [ref] = args.operands;
  return { ...snapshotTarget(args), ref };
}

export function locate(callDaemon: CallDaemon, params: LocateParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.LOCATE, params, timeoutMs);
}
