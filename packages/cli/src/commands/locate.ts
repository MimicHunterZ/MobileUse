import { DaemonMethod, type LocateParams } from "@mimichunterz/mobileuse-protocol";
import { type CommandArgs, parseValue, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";
import { commands } from "../definitions/runtime.ts";

export function parseLocate(args: CommandArgs): LocateParams {
  const ref = parseValue(commands.locate.usages[0].args[0], args.positionals[1]);
  return { ...snapshotTarget(args), ref };
}

export function locate(callDaemon: CallDaemon, params: LocateParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.LOCATE, params, timeoutMs);
}
