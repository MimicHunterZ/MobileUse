import { DaemonMethod, type TreeGetParams } from "@mimichunterz/mobileuse-protocol";
import { type CommandArgs, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function parseTree(args: CommandArgs<"tree">): TreeGetParams {
  const {
    operands: [rootId],
    values: { format, depth },
    booleans,
  } = args;
  const full = booleans.has("full");
  return {
    ...snapshotTarget(args),
    ...(rootId !== undefined ? { rootId } : {}),
    ...(full ? { full: true } : {}),
    ...(depth !== undefined ? { depth } : {}),
    format,
  };
}

export function tree(callDaemon: CallDaemon, params: TreeGetParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.TREE_GET, params, timeoutMs);
}
