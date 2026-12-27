import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import {
  checkSchema,
  LOGS_DELIVER,
  LogBatchSchema,
  type LogRecord,
  type LogsParams,
  LogsParamsSchema,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "../argv.ts";

export type LogConsumer = (records: LogRecord[], signal: AbortSignal) => Promise<boolean>;

export function parseLogs(
  { values, timeoutMs }: CommandArgs<"logs">,
  startedAt: number,
): LogsParams {
  const { since, timeout: _timeout, ...filters } = values;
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

export function bindLogConsumers(rpc: RpcConnection) {
  const consumers = new Map<string, LogConsumer>();
  rpc.onRequest(async ({ method, params }, signal) => {
    if (method !== LOGS_DELIVER || !checkSchema(LogBatchSchema, params))
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log delivery");
    const consume = consumers.get(params.requestId);
    if (!consume) throw new RpcProtocolError("DISCONNECTED", "Log request ended");
    return consume(params.records, signal);
  });
  return consumers;
}

export function scriptLogs(options: Record<string, unknown>) {
  const { onRecord, ...filters } = options;
  if (typeof onRecord !== "function")
    throw new RpcProtocolError("INVALID_ARGS", "logs requires an onRecord function");
  const consume: LogConsumer = async (records, signal) => {
    for (const record of records) {
      signal.throwIfAborted();
      if ((await onRecord(record)) === false) return false;
    }
    return true;
  };
  return { filters, consume };
}

export const writeLogs: LogConsumer = async (records, signal) => {
  signal.throwIfAborted();
  const json = records.map((record) => JSON.stringify(record)).join("\n");
  return new Promise<boolean>((resolve, reject) => {
    process.stdout.write(`${json}\n`, (error) => {
      if (error) reject(error);
      else resolve(true);
    });
  });
};
