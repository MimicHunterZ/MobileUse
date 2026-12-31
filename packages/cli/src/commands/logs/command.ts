import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import { checkSchema, type LogsParams, LogsParamsSchema } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "../../argv.ts";
import { commands } from "../../definitions/runtime.ts";
import type { LogConsumer } from "./client.ts";

export type LogCommand = CommandArgs<"logs"> & { consume: LogConsumer };

export function parseLogs(
  { values, timeoutMs }: CommandArgs<"logs">,
  startedAt: number,
): LogsParams {
  const { since, ...filters } = values;
  if (filters.launch && (!filters.follow || filters.app?.length !== 1))
    throw new RpcProtocolError("INVALID_ARGS", commands.logs.constraints[0]);
  const target = filters.app?.length === 1 ? filters.app[0] : undefined;
  if (target) {
    const [, device, app, pid] = /^(?:(.+)\/)?([^/:]+)(?::([1-9]\d*))?$/.exec(target) ?? [];
    if (!app || (device && filters.device && device !== filters.device) || (pid && filters.launch))
      throw new RpcProtocolError(
        "INVALID_ARGS",
        "Expected an app ID on the selected device. Use --pid for process filtering.",
      );
    if (device) filters.device = device;
    filters.app = [app];
    if (pid) filters.pid ??= [Number(pid)];
  }
  const sinceMs = since?.reduce((max, value) => Math.max(max, parseDurationMs(value, "since")), 0);
  if (sinceMs !== undefined && !Number.isSafeInteger(sinceMs))
    throw new RpcProtocolError("INVALID_ARGS", "Invalid --since duration");
  const params = {
    ...filters,
    ...(sinceMs !== undefined && { sinceMs }),
    deadlineMs: startedAt + timeoutMs,
  };
  if (!checkSchema(LogsParamsSchema, params))
    throw new RpcProtocolError("INVALID_ARGS", "Invalid log filters");
  return params;
}
