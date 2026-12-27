import { fstatSync, writeSync } from "node:fs";
import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import {
  checkSchema,
  LOGS_DELIVER,
  LogDeliverySchema,
  type LogPayload,
  type LogsParams,
  LogsParamsSchema,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "../argv.ts";
import { commands } from "../definitions/runtime.ts";

export type LogConsumer = (payload: LogPayload, signal: AbortSignal) => Promise<boolean>;

export function parseLogs(
  { values, booleans, timeoutMs }: CommandArgs<"logs">,
  startedAt: number,
): LogsParams {
  const { since, timeout: _timeout, ...filters } = values;
  const launch = booleans.has("launch");
  if (launch && (!booleans.has("follow") || filters.app?.length !== 1))
    throw new RpcProtocolError("INVALID_ARGS", commands.logs.constraints[0]);
  const sinceMs = since?.reduce((max, value) => Math.max(max, parseDurationMs(value, "since")), 0);
  if (sinceMs !== undefined && !Number.isSafeInteger(sinceMs))
    throw new RpcProtocolError("INVALID_ARGS", "Invalid --since duration");
  const params = {
    ...filters,
    ...(launch && { launch }),
    ...(booleans.has("follow") && { follow: true }),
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
    if (method !== LOGS_DELIVER || !checkSchema(LogDeliverySchema, params))
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log delivery");
    const consume = consumers.get(params.requestId);
    if (!consume) throw new RpcProtocolError("DISCONNECTED", "Log request ended");
    return consume(params.payload, signal);
  });
  return consumers;
}

export function scriptLogs(options: Record<string, unknown>) {
  const { onRecord, onReady, ...filters } = options;
  const { follow } = filters;
  if (onReady !== undefined && (typeof onReady !== "function" || follow !== true))
    throw new RpcProtocolError("INVALID_ARGS", "onReady requires a function and follow=true");
  if (typeof onRecord !== "function")
    throw new RpcProtocolError("INVALID_ARGS", "logs requires an onRecord function");
  const consume: LogConsumer = async (payload, signal) => {
    if ("ready" in payload) return (await onReady?.()) !== false;
    for (const record of payload.records) {
      signal.throwIfAborted();
      if ((await onRecord(record)) === false) return false;
    }
    return true;
  };
  return { filters, consume };
}

export function monitorLogPipe(stop: (error: NodeJS.ErrnoException) => void) {
  const { fd } = process.stdout;
  const stat = fstatSync(fd);
  if (!stat.isFIFO() && !stat.isSocket()) return;
  // A quiet subscription never writes a record that would expose a closed reader.
  const empty = Buffer.alloc(0);
  return setInterval(() => {
    try {
      writeSync(fd, empty);
    } catch (error) {
      if (error instanceof Error) stop(error);
    }
  }, 250).unref();
}

export const writeLogs: LogConsumer = async (payload, signal) => {
  signal.throwIfAborted();
  if ("ready" in payload) {
    process.stderr.write(`${JSON.stringify(payload)}\n`);
    return true;
  }
  const json = payload.records.map((record) => JSON.stringify(record)).join("\n");
  return new Promise<boolean>((resolve, reject) => {
    process.stdout.write(`${json}\n`, (error) => {
      if (error) reject(error);
      else resolve(true);
    });
  });
};
