import {
  DaemonMethod,
  DEFAULT_TREE_FORMAT,
  type TreeGetJsonResult,
  type TreeGetParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, parseNodeRef, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";
import type { CliRunResult } from "../output.ts";

export function parseTree(args: CommandArgs): TreeGetParams {
  const { positionals, flags } = args;
  const refArg = positionals[1];
  if (positionals.length > 2) {
    throw new RpcProtocolError("INVALID_ARGS", `Unexpected argument: ${positionals[2]}`);
  }
  const rootId = refArg !== undefined ? parseNodeRef(refArg) : undefined;
  const full = flags.booleans.has("full");
  const formatRaw = flags.values.format ?? DEFAULT_TREE_FORMAT;
  if (formatRaw !== "yaml" && formatRaw !== "json" && formatRaw !== "text") {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Invalid --format "${formatRaw}": expected yaml, json or text`,
    );
  }
  const depthRaw = flags.values.depth;
  let depth: number | undefined;
  if (depthRaw !== undefined) {
    if (!/^\d+$/.test(depthRaw)) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `Invalid --depth "${depthRaw}": expected integer >= 1`,
      );
    }
    depth = Number.parseInt(depthRaw, 10);
    if (depth < 1) {
      throw new RpcProtocolError("INVALID_ARGS", "--depth must be >= 1");
    }
  }

  return {
    ...snapshotTarget(args),
    ...(rootId !== undefined ? { rootId } : {}),
    ...(full ? { full: true } : {}),
    ...(depth !== undefined ? { depth } : {}),
    format: formatRaw,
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
