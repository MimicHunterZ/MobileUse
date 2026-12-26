import { setImmediate as yieldToIO } from "node:timers/promises";
import {
  canWaitForLogs,
  type LogEntry,
  type LogGap,
  LogLevels,
  type LogsParams,
  type LogsResult,
  MAX_FRAME_BYTES,
  type Platform,
} from "@mimichunterz/mobileuse-protocol";
import {
  MAX_RPC_TIMEOUT_MS,
  RpcProtocolError,
  type RpcReplyOptions,
} from "@mimichunterz/mobileuse-rpc";
import { parseDurationMs } from "../duration.ts";
import { logFilter } from "./filter.ts";
import type { LogRange, LogWindow } from "./window.ts";

export function validateLogQuery(params: LogsParams, platform: Platform) {
  const {
    after,
    app,
    clear,
    continuation,
    launch,
    level,
    mark,
    scope,
    since,
    tag,
    text,
    until,
    wait,
  } = params;
  if (
    (clear || mark || launch) &&
    (after ||
      since ||
      tag ||
      text ||
      params.filter ||
      level ||
      wait ||
      scope ||
      continuation ||
      params.exportAt !== undefined ||
      until ||
      (launch && (app || clear || mark)) ||
      (clear && (app || mark)))
  ) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Log launch, mark and clear cannot be combined with filters or each other",
    );
  }
  if (launch && platform !== "ios")
    throw new RpcProtocolError("UNSUPPORTED", "Launching with a console requires an iOS simulator");
  if (app && scope && scope !== "app")
    throw new RpcProtocolError("INVALID_ARGS", "An app selector requires app scope");
  if (
    (continuation && !after) ||
    (until && !continuation) ||
    ((params.exportAt !== undefined || until) && wait)
  ) {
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
  const filter = logFilter(params, platform);
  const threshold = level ? LogLevels.indexOf(level) : 0;
  const matches = (entry: LogEntry) =>
    LogLevels.indexOf(entry.level) >= threshold &&
    (!tag || entry.tag === tag || entry.category === tag) &&
    (!text || entry.message.includes(text)) &&
    (!filter || filter(entry));
  return { waitMs, since: since ? (params.exportAt ?? Date.now()) - sinceMs : 0, matches };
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
  matches: (entry: LogEntry) => boolean;
  range: LogRange;
  params: LogsParams;
  requestId: string;
  deadline: number;
  waitMs: number;
  signal: AbortSignal;
  reply?: RpcReplyOptions;
}

async function scanPage(window: LogWindow, read: LogRead, until: number, previous: LogGap[]) {
  const { range, params, requestId, signal, matches } = read;
  const current = window.guard(signal);
  const frameBytes = (result: LogsResult) =>
    Buffer.byteLength(JSON.stringify({ id: requestId, result }));
  const page = window.page(
    range,
    until,
    previous,
    params.exportAt !== undefined ? matches : undefined,
  );
  using progress = page.progress;
  const initial = page.result(until);
  if (range.after === until) return initial;
  const header = frameBytes(initial);
  const available = MAX_FRAME_BYTES - header;
  const entries: LogEntry[] = [];
  const check = () => {
    current();
    if (progress.missed) {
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
  for (const row of page.rows) {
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
    if (row) progress.scanned = row.entry.sequence;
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
    progress.deferMatch(entry);
    check();
    requirePageProgress(entries, window, range.sessionId, entry);
    used -= Buffer.byteLength(JSON.stringify(entry)) + 1;
    result = page.result(entry.sequence - 1);
  }
  result.entries = entries;
  if (read.reply && entries.length) reservation.send(read.reply);
  return result;
}

export async function readLogs(window: LogWindow, read: LogRead): Promise<LogsResult> {
  const { range, params, deadline, waitMs, signal } = read;
  const current = window.guard(signal);
  const fixed = params.until ? window.parse(params.until) : undefined;
  if (fixed && (fixed.sequence < range.after || fixed.sessionId !== range.sessionId)) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Log end must follow the start cursor for the same target",
    );
  }
  let scan = read;
  let waitingUntil: number | undefined;
  let previous: LogGap[] = [];
  for (;;) {
    current();
    const finalScan = !waitMs || (waitingUntil !== undefined && Date.now() >= waitingUntil);
    const until = fixed?.sequence ?? window.tail;
    const result = await scanPage(window, scan, until, previous);
    current();
    if (result.entries.length || finalScan || !canWaitForLogs(result.state)) return result;
    const now = Date.now();
    waitingUntil ??= Math.min(deadline, now + waitMs);
    if (now >= deadline || (now >= waitingUntil && until === window.tail)) return result;
    scan = { ...read, range: { ...range, after: until } };
    previous = result.gaps;
    if (until === window.tail) await window.wait(signal, waitingUntil);
  }
}
