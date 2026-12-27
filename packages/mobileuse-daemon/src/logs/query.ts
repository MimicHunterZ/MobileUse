import {
  checkSchema,
  LOGS_DELIVER,
  type LogDelivery,
  type LogDeliveryResult,
  LogDeliveryResultSchema,
  LogLevels,
  type LogPayload,
  type LogRecord,
  type LogsParams,
  MAX_FRAME_BYTES,
} from "@mimichunterz/mobileuse-protocol";
import {
  FrameTooLargeError,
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
  matchesWithoutApp(row: LogRecord, since: number | undefined): boolean;
  send(records: LogRecord[], since: number | undefined): Promise<void>;
}

function includes<T>(filter: T[] | undefined, value: T | undefined) {
  return !filter || (value !== undefined && filter.includes(value));
}

function matchesWithoutApp(p: LogsParams, row: LogRecord, since: number | undefined) {
  const { level: severity } = row;
  return (
    includes(p.process, row.process) &&
    includes(p.pid, row.pid) &&
    includes(p.tid, row.tid) &&
    includes(p.tag, row.tag) &&
    (!p.level ||
      (severity !== undefined &&
        p.level.some((level) => LogLevels.indexOf(level) <= LogLevels.indexOf(severity)))) &&
    (!p.text || p.text.some((text) => row.message.includes(text))) &&
    (since === undefined || (row.timestamp !== undefined && Date.parse(row.timestamp) >= since))
  );
}

export async function sendLogPacket(
  peer: LogPeer,
  payload: LogDelivery["payload"],
  signal: AbortSignal,
): Promise<LogDeliveryResult> {
  signal.throwIfAborted();
  let request: ReturnType<RpcConnection["startRequest"]>;
  try {
    request = peer.connection.startRequest(
      LOGS_DELIVER,
      { requestId: peer.requestId, payload },
      { signal, timeoutMs: 0 },
    );
  } catch (error) {
    // RPC rejects an oversized frame before writing it. Never retry a sent request.
    if (
      !(error instanceof FrameTooLargeError) ||
      !("records" in payload) ||
      payload.records.length < 2
    )
      throw error;
    const { records } = payload;
    const mid = Math.floor(records.length / 2);
    if (!(await sendLogPacket(peer, { records: records.slice(0, mid) }, signal))) return false;
    return sendLogPacket(peer, { records: records.slice(mid) }, signal);
  }
  const ack = await request.response;
  signal.throwIfAborted();
  if (!checkSchema(LogDeliveryResultSchema, ack))
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log acknowledgement");
  return ack;
}

export async function readLogs(
  device: DiscoveredDevice,
  params: LogsParams,
  request: AbortSignal,
  unlocked: AbortSignal,
  peer: LogPeer,
) {
  if (params.launch && (!params.follow || params.app?.length !== 1))
    throw new RpcProtocolError("INVALID_ARGS", "--launch requires --follow and a single app");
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
  async function packet(payload: LogDelivery["payload"]) {
    if (!(await sendLogPacket(peer, payload, signal))) end.abort(done);
    signal.throwIfAborted();
  }
  function deliver(payload: LogPayload) {
    // A single console line can exceed a frame. Allow six bytes per escaped code unit plus metadata.
    const block = Math.floor(MAX_FRAME_BYTES / 8);
    pending = pending.then(async () => {
      if ("ready" in payload || payload.records.every((row) => row.message.length <= block))
        return packet(payload);
      for (const record of payload.records) {
        let message = record.message;
        while (message.length > block) {
          await packet({ messagePart: message.slice(0, block) });
          message = message.slice(block);
        }
        await packet({ records: [{ ...record, message }] });
      }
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
    matchesWithoutApp: (row, since) => matchesWithoutApp(params, row, since),
    async send(batch, since) {
      signal.throwIfAborted();
      const records = batch.filter(
        (row) => includes(params.app, row.app) && matchesWithoutApp(params, row, since),
      );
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
