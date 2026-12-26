import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import { DaemonMethod, type LogsParams } from "@mimichunterz/mobileuse-protocol";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, snapshotTarget } from "../argv.ts";
import { type CallDaemon, receiptTimeoutMs } from "../call-daemon.ts";
import { commands } from "../definitions/runtime.ts";

export type LogCommand = CommandArgs<"logs" | "logs export">;

export interface LogQuery {
  params: LogsParams;
  timeoutMs: number;
}

export function parseLogs(args: LogCommand): LogQuery {
  const { app, scope, after, since, level, tag, text, filter } = args.values;
  const projectApps = args.values["project-apps"];
  const matchCase = args.booleans.has("match-case");
  const wait = args.path === "logs" ? args.values.wait : undefined;
  const launch = args.path === "logs" ? args.values.launch : undefined;
  const mark = args.booleans.has("mark");
  const clear = args.booleans.has("clear");
  if ((app && scope && scope !== "app") || (!filter && (projectApps || matchCase)))
    throw new RpcProtocolError("INVALID_ARGS", commands.logs.constraints[0]);
  const follow = args.booleans.has("follow");
  const filtered = scope || after || since || level || tag || text || filter || wait || follow;
  if (
    ((mark || clear || launch) && filtered) ||
    (clear && (mark || app)) ||
    (launch && (mark || clear || app))
  )
    throw new RpcProtocolError("INVALID_ARGS", commands.logs.constraints[1]);

  const timeoutMs = args.timeoutMs + (wait ? parseDurationMs(wait, "wait") : 0);
  if (timeoutMs > MAX_RPC_TIMEOUT_MS)
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `--wait plus --timeout must not exceed ${MAX_RPC_TIMEOUT_MS}ms`,
    );
  return {
    timeoutMs: receiptTimeoutMs(timeoutMs),
    params: {
      ...snapshotTarget(args),
      ...(args.path === "logs export" && { exportAt: Date.now() }),
      ...(scope && { scope }),
      ...(after && { after }),
      ...(since && { since }),
      ...(level && { level }),
      ...(tag && { tag }),
      ...(text && { text }),
      ...(filter && { filter }),
      ...(matchCase && { matchCase }),
      ...(projectApps && { projectApps }),
      ...(wait && { wait }),
      ...(launch && { launch }),
      ...(mark && { mark }),
      ...(clear && { clear }),
    },
  };
}

export function logs(call: CallDaemon, { params, timeoutMs }: LogQuery) {
  return call(DaemonMethod.LOGS, params, timeoutMs);
}
