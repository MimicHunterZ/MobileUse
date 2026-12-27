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

export type LogConsumer = (payload: LogPayload, checkActive: () => void) => Promise<boolean>;
export type LogSubscription = { consume: LogConsumer; deadlineMs: number };

export function parseLogs(
  { values, booleans, timeoutMs }: CommandArgs<"logs">,
  startedAt: number,
): LogsParams {
  const { since, timeout: _timeout, ...filters } = values;
  const launch = booleans.has("launch");
  if (launch && (!booleans.has("follow") || filters.app?.length !== 1))
    throw new RpcProtocolError("INVALID_ARGS", commands.logs.constraints[0]);
  const target = filters.app?.length === 1 ? filters.app[0] : undefined;
  if (target) {
    const [, device, app, pid] = /^(?:(.+)\/)?([^/:]+)(?::([1-9]\d*))?$/.exec(target) ?? [];
    if (!app || (device && filters.device && device !== filters.device) || (pid && launch))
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
  const consumers = new Map<string, LogSubscription & { prefix: string }>();
  rpc.onRequest(async ({ method, params }, signal) => {
    if (method !== LOGS_DELIVER || !checkSchema(LogDeliverySchema, params))
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log delivery");
    const { requestId, payload } = params;
    const checkActive = () => {
      signal.throwIfAborted();
      const stream = consumers.get(requestId);
      if (!stream) throw new RpcProtocolError("DISCONNECTED", "Log request ended");
      if (Date.now() >= stream.deadlineMs) throw new RpcProtocolError("TIMEOUT", "Logs timed out");
      return stream;
    };
    const stream = checkActive();
    if ("messagePart" in payload) {
      stream.prefix += payload.messagePart;
      return true;
    }
    if (stream.prefix) {
      if (!("records" in payload) || payload.records.length !== 1 || !payload.records[0])
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing log continuation");
      payload.records[0].message = stream.prefix + payload.records[0].message;
      stream.prefix = "";
    }
    return stream.consume(payload, checkActive);
  });
  return (id: string, subscription: LogSubscription) => {
    consumers.set(id, { ...subscription, prefix: "" });
    return () => consumers.delete(id);
  };
}

export function scriptLogs(options: Record<string, unknown>) {
  const { onRecord, onReady, ...filters } = options;
  const { follow } = filters;
  if (onReady !== undefined && (typeof onReady !== "function" || follow !== true))
    throw new RpcProtocolError("INVALID_ARGS", "onReady requires a function and follow=true");
  if (typeof onRecord !== "function")
    throw new RpcProtocolError("INVALID_ARGS", "logs requires an onRecord function");
  let failure: { cause: unknown } | undefined;
  const consume: LogConsumer = async (payload, checkActive) => {
    try {
      if ("ready" in payload) return (await onReady?.()) !== false;
      for (const record of payload.records) {
        checkActive();
        if ((await onRecord(record)) === false) return false;
      }
      return true;
    } catch (cause) {
      checkActive();
      failure = { cause };
      return false;
    }
  };
  return {
    filters,
    consume,
    get failure() {
      return failure;
    },
  };
}

const empty = Buffer.alloc(0);

function probeLogPipe(): NodeJS.ErrnoException | undefined {
  try {
    writeSync(process.stdout.fd, empty);
    return undefined;
  } catch (error) {
    if (error instanceof Error) return error;
    throw error;
  }
}

export function monitorLogPipe(stop: (error: NodeJS.ErrnoException) => void) {
  const stat = fstatSync(process.stdout.fd);
  if (!stat.isFIFO() && !stat.isSocket()) return;
  // A quiet subscription never writes a record that would expose a closed reader.
  return setInterval(() => {
    const error = probeLogPipe();
    if (error) stop(error);
  }, 250).unref();
}

export const writeLogs: LogConsumer = async (payload) => {
  if ("ready" in payload) {
    const error = probeLogPipe();
    if (error?.code === "EPIPE") return false;
    if (error) throw error;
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
