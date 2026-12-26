import { setImmediate as yieldToIO } from "node:timers/promises";
import {
  type LogEntry,
  LogLevels,
  type LogsParams,
  type LogsResult,
  MAX_FRAME_BYTES,
} from "@mimichunterz/mobileuse-protocol";
import {
  MAX_RPC_TIMEOUT_MS,
  RpcProtocolError,
  type RpcReplyOptions,
} from "@mimichunterz/mobileuse-rpc";
import { parseDurationMs } from "../duration.ts";
import type { LogRange, LogWindow } from "./window.ts";

export function validateLogQuery(params: LogsParams) {
  const { after, app, clear, continuation, level, mark, scope, since, tag, text, until, wait } =
    params;
  if (
    (clear || mark) &&
    (after ||
      since ||
      tag ||
      text ||
      level ||
      wait ||
      scope ||
      continuation ||
      params.export ||
      until ||
      (clear && (app || mark)))
  ) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Log mark and clear cannot be combined with filters or each other",
    );
  }
  if (app && scope && scope !== "app")
    throw new RpcProtocolError("INVALID_ARGS", "An app selector requires app scope");
  if ((continuation && !after) || (until && !continuation) || ((params.export || until) && wait)) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Log continuation needs a cursor; a fixed end excludes waiting",
    );
  }
  const waitMs = wait ? parseDurationMs(wait, "wait") : 0;
  const sinceMs = since ? parseDurationMs(since, "since") : 0;
  if (!Number.isSafeInteger(sinceMs) || waitMs > MAX_RPC_TIMEOUT_MS) {
    throw new RpcProtocolError("INVALID_ARGS", "Log duration is out of range");
  }
  return { waitMs, since: since ? Date.now() - sinceMs : 0 };
}

function filterFor({ level, tag, text }: LogsParams) {
  const threshold = level ? LogLevels.indexOf(level) : 0;
  return (entry: LogEntry) =>
    LogLevels.indexOf(entry.level) >= threshold &&
    (!tag || entry.tag === tag || entry.category === tag) &&
    (!text || entry.message.includes(text));
}

function requirePageProgress(
  entries: LogEntry[],
  window: LogWindow,
  sessionId: string | undefined,
  entry: LogEntry,
) {
  if (entries.length) return;
  throw new RpcProtocolError("UNSUPPORTED", "One complete log entry exceeds the RPC frame size", {
    sequence: entry.sequence,
    resumeCursor: window.cursor(entry.sequence, sessionId),
  });
}

interface LogRead {
  range: LogRange;
  params: LogsParams;
  requestId: string;
  deadline: number;
  signal: AbortSignal;
  reply?: RpcReplyOptions;
}

async function scanPage(window: LogWindow, read: LogRead, after: number, until: number) {
  const { range, params, requestId, signal } = read;
  const current = window.guard(signal);
  const matches = filterFor(params);
  const frameBytes = (result: LogsResult) =>
    Buffer.byteLength(JSON.stringify({ id: requestId, result }));
  const page = window.page(range, until, params.export === true);
  using progress = page.progress;
  const initial = page.result(until);
  if (after === until) return initial;
  const header = frameBytes(initial);
  const available = MAX_FRAME_BYTES - header;
  const entries: LogEntry[] = [];
  const check = () => {
    current();
    if (progress?.missed) {
      throw new RpcProtocolError("STALE_REF", "Logs were evicted during export", {
        gaps: page.result(until).gaps,
      });
    }
  };
  using reservation = await window.delivery.reserve(header + window.retainedBytes, signal);
  check();
  let end = until;
  let used = 0;
  let nextYield = performance.now() + 4;
  for (const row of page.rows(after)) {
    if (row && matches(row.entry)) {
      const { entry, size } = row;
      const extra = size + (entries.length ? 1 : 0);
      if (used + extra > available) {
        requirePageProgress(entries, window, range.sessionId, entry);
        end = entry.sequence - 1;
        break;
      }
      entries.push(entry);
      used += extra;
    }
    if (progress && row) progress.scanned = row.entry.sequence;
    if (performance.now() >= nextYield) {
      await yieldToIO();
      check();
      nextYield = performance.now() + 4;
    }
  }
  let result = page.result(end);
  // Concurrent evictions may add gap metadata during a long scan.
  while (frameBytes(result) + used > MAX_FRAME_BYTES) {
    const entry = entries.pop();
    if (!entry)
      throw new RpcProtocolError("UNSUPPORTED", "Log source metadata exceeds the RPC frame size");
    requirePageProgress(entries, window, range.sessionId, entry);
    used -= Buffer.byteLength(JSON.stringify(entry)) + 1;
    result = page.result(entry.sequence - 1);
  }
  result.entries = entries;
  if (read.reply && entries.length) reservation.send(read.reply);
  return result;
}

export async function readLogs(window: LogWindow, read: LogRead): Promise<LogsResult> {
  const { range, params, deadline, signal } = read;
  const current = window.guard(signal);
  const fixed = params.until ? window.parse(params.until) : undefined;
  if (fixed && (fixed.sequence < range.after || fixed.sessionId !== range.sessionId)) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Log end must follow the start cursor for the same target",
    );
  }
  let after = range.after;
  for (;;) {
    current();
    const until = fixed?.sequence ?? window.tail;
    const result = await scanPage(window, read, after, until);
    current();
    if (result.entries.length || fixed || Date.now() >= deadline) return result;
    if (result.state !== "active" && result.state !== "starting") return result;
    after = until;
    if (until === window.tail) await window.wait(signal, deadline);
  }
}
