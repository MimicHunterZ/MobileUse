import {
  LOGS_DELIVER,
  LogLevels,
  type LogPayload,
  type LogRecord,
  type LogsParams,
} from "@mimichunterz/mobileuse-protocol";
import {
  MAX_RPC_TIMEOUT_MS,
  type RpcConnection,
  RpcProtocolError,
} from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "../discovery/device.ts";
import { androidLogs } from "./android.ts";
import { iosLogs } from "./ios.ts";

export interface LogPeer {
  connection: RpcConnection;
  requestId: string;
}

export interface LogQuery {
  signal: AbortSignal;
  params: LogsParams;
  launch: string | undefined;
  checkActive(): void;
  abort(error: Error): void;
  ready(): Promise<void>;
  send(records: LogRecord[], since: number | undefined): Promise<void>;
}

function includes<T>(filter: T[] | undefined, value: T | undefined) {
  return !filter || (value !== undefined && filter.includes(value));
}

function matches(p: LogsParams, row: LogRecord, since: number | undefined) {
  const { level: severity } = row;
  return (
    includes(p.app, row.app) &&
    includes(p.process, row.process) &&
    includes(p.pid, row.pid) &&
    includes(p.tid, row.tid) &&
    includes(p.tag, row.tag) &&
    (!p.level ||
      (severity !== undefined &&
        p.level.some((level) => LogLevels.indexOf(level) <= LogLevels.indexOf(severity)))) &&
    (!p.text || p.text.some((text) => row.message.includes(text))) &&
    (since === undefined || Date.parse(row.timestamp) >= since)
  );
}

export async function readLogs(
  device: DiscoveredDevice,
  params: LogsParams,
  request: AbortSignal,
  unlocked: AbortSignal,
  { connection, requestId }: LogPeer,
) {
  if (params.launch && (!params.follow || params.app?.length !== 1))
    throw new RpcProtocolError("INVALID_ARGS", "--launch requires --follow and a single app");
  if (params.launch && device.platform === "ios")
    throw new RpcProtocolError("UNSUPPORTED", "Simulator console launch is unavailable");
  if (device.state !== "online")
    throw new RpcProtocolError("DISCONNECTED", "Log device is offline");
  const end = new AbortController();
  const signal = AbortSignal.any([request, unlocked, end.signal]);
  const timeout = new RpcProtocolError("TIMEOUT", "Logs timed out");
  const remaining = params.deadlineMs - Date.now();
  if (remaining <= 0) throw timeout;
  if (remaining > MAX_RPC_TIMEOUT_MS)
    throw new RpcProtocolError("INVALID_ARGS", "Log deadline exceeds the RPC timer range");
  const timer = setTimeout(() => end.abort(timeout), remaining);
  const done = new Error("Log consumer finished");
  let pending = Promise.resolve();
  function deliver(payload: LogPayload) {
    // Multiple platform streams share one ordered consumer, including async script callbacks.
    pending = pending.then(async () => {
      signal.throwIfAborted();
      const ack = await connection.request(
        LOGS_DELIVER,
        { requestId, payload },
        { signal, timeoutMs: 0 },
      );
      if (ack === false) end.abort(done);
      signal.throwIfAborted();
      if (ack !== true)
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log acknowledgement");
    });
    return pending;
  }
  const query: LogQuery = {
    signal,
    params,
    launch: params.launch ? params.app?.[0] : undefined,
    checkActive() {
      signal.throwIfAborted();
      if (Date.now() >= params.deadlineMs) throw timeout;
    },
    abort: (error) => end.abort(error),
    ready: () => deliver({ ready: true }),
    async send(batch, since) {
      signal.throwIfAborted();
      const records = batch.filter((row) => matches(params, row, since));
      if (records.length) await deliver({ records });
    },
  };
  try {
    await (device.platform === "android" ? androidLogs(device, query) : iosLogs(device, query));
    signal.throwIfAborted();
    if (params.follow) throw new RpcProtocolError("DISCONNECTED", "Log stream ended unexpectedly");
  } catch (error) {
    if (signal.reason !== done) {
      signal.throwIfAborted();
      throw error;
    }
  } finally {
    clearTimeout(timer);
  }
  return {};
}
