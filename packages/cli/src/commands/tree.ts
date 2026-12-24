import {
  DaemonMethod,
  type TreeGetJsonResult,
  type TreeGetParams,
} from "@mimichunterz/mobileuse-protocol";
import { type CommandArgs, parseValue, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";
import { commands, treeFormat } from "../definitions/runtime.ts";
import { depthOption } from "../definitions/tree.ts";
import type { CliRunResult } from "../output.ts";

export function parseTree(args: CommandArgs): TreeGetParams {
  const { positionals, flags } = args;
  const refArg = positionals[1];
  const rootId =
    refArg === undefined ? undefined : parseValue(commands.tree.usages[0].args[0], refArg);
  const full = flags.booleans.has("full");
  const format = parseValue(treeFormat.value, flags.values.format);
  const depthRaw = flags.values.depth;
  const depth = depthRaw === undefined ? undefined : parseValue(depthOption.value, depthRaw);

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
