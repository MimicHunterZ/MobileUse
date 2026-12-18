import {
  DaemonMethod,
  DEFAULT_TREE_FORMAT,
  type TreeGetJsonResult,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, getStringFlag, parseNodeRef, snapshotTarget } from "../argv.ts";
import { callDaemon } from "../call-daemon.ts";
import type { CliRunResult } from "../output.ts";

export async function tree(
  rpc: RpcConnection,
  args: CommandArgs,
  success: (data: TreeGetJsonResult) => CliRunResult,
): Promise<CliRunResult> {
  const { positionals, flags, timeoutMs } = args;
  const refArg = positionals[1];
  if (positionals.length > 2) {
    throw new RpcProtocolError("INVALID_ARGS", `Unexpected argument: ${positionals[2]}`);
  }
  const rootId = refArg ? parseNodeRef(refArg) : undefined;
  const full = flags.get("full") === true;
  const formatRaw = getStringFlag(flags, "format") ?? DEFAULT_TREE_FORMAT;
  if (formatRaw !== "yaml" && formatRaw !== "json" && formatRaw !== "text") {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Invalid --format "${formatRaw}": expected yaml, json or text`,
    );
  }
  const depthRaw = getStringFlag(flags, "depth");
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

  const data = await callDaemon(
    rpc,
    DaemonMethod.TREE_GET,
    {
      ...snapshotTarget(args),
      ...(rootId !== undefined ? { rootId } : {}),
      ...(full ? { full: true } : {}),
      ...(depth !== undefined ? { depth } : {}),
      format: formatRaw,
    },
    timeoutMs,
  );

  if ("text" in data) return { exitCode: 0, stdout: data.text };
  if ("yaml" in data) return { exitCode: 0, stdout: data.yaml };
  return success(data);
}
