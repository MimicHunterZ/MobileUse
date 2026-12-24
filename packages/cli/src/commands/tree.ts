import {
  DaemonMethod,
  type TreeGetJsonResult,
  type TreeGetParams,
} from "@mimichunterz/mobileuse-protocol";
import { type CommandArgs, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";
import type { CliRunResult } from "../output.ts";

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

export async function tree(
  callDaemon: CallDaemon,
  params: TreeGetParams,
  timeoutMs: number,
  success: (data: TreeGetJsonResult) => CliRunResult,
): Promise<CliRunResult> {
  const data = await callDaemon(DaemonMethod.TREE_GET, params, timeoutMs);
  if ("text" in data) return { exitCode: 0, stdout: data.text };
  if ("yaml" in data) return { exitCode: 0, stdout: data.yaml };
  return success(data);
}
