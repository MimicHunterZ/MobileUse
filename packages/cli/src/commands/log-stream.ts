import { once } from "node:events";
import { type FileHandle, open } from "node:fs/promises";
import { resolve } from "node:path";
import { getDefaultHighWaterMark } from "node:stream";
import {
  canWaitForLogs,
  checkSchema,
  type JsonValue,
  type LogEntry,
  type LogGap,
  LogGapSchema,
  type LogsParams,
  type LogsResult,
  parseLogCursor,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CommandSession } from "../execute.ts";
import { ERROR_EXIT_CODES, SUCCESS_EXIT_CODE } from "../exit-codes.ts";
import { type CliRunResult, isClosedPipe } from "../output.ts";
import { type LogCommand, parseLogs } from "./logs.ts";

type ReadPage = (params: LogsParams) => Promise<LogsResult>;

function resume(params: LogsParams, page: LogsResult): LogsParams {
  const { app, since, wait, ...filters } = params;
  return { ...filters, after: page.endCursor, continuation: true };
}

async function followLogs(
  params: LogsParams,
  read: ReadPage,
  wait: string,
  format: (page: LogsResult) => string,
  signal: AbortSignal,
) {
  let page = await read(params);
  let previous: LogsResult["state"] | undefined;
  for (;;) {
    signal.throwIfAborted();
    const done = !page.hasMore && !canWaitForLogs(page.state);
    if (done) {
      return new Promise<void>((resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        process.stdout.write(format(page), (error) => {
          if (!error) resolve();
        });
      });
    }
    if (page.entries.length || page.gaps.length || previous !== page.state) {
      if (!process.stdout.write(format(page))) await once(process.stdout, "drain", { signal });
    }
    previous = page.state;
    page = await read({ ...resume(params, page), ...(!page.hasMore && { wait }) });
  }
}

function* jsonLines(entries: LogEntry[]) {
  const batchSize = getDefaultHighWaterMark(false);
  let text = "";
  for (const entry of entries) {
    text += `${JSON.stringify(entry)}\n`;
    if (text.length < batchSize) continue;
    yield Buffer.from(text);
    text = "";
  }
  if (text) yield Buffer.from(text);
}

async function writePage(
  file: FileHandle,
  entries: LogEntry[],
  signal: AbortSignal,
  progress: { written: number },
) {
  for (const batch of jsonLines(entries)) {
    let pending = batch;
    while (pending.length) {
      signal.throwIfAborted();
      const { bytesWritten } = await file.write(pending);
      if (!bytesWritten) throw new Error("No progress writing log file");
      const bytes = pending.subarray(0, bytesWritten);
      for (let i = bytes.indexOf(10); i !== -1; i = bytes.indexOf(10, i + 1)) progress.written++;
      pending = pending.subarray(bytesWritten);
    }
  }
}

function cursorSequence(cursor: string) {
  const position = parseLogCursor(cursor);
  if (!position) throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log export cursor");
  return position.sequence;
}

function exportLimits(first: LogsResult, gaps: Map<string, LogGap>) {
  const limits = { app: 0, system: 0 };
  for (const { source, lastSequence } of first.sources)
    limits[source] = Math.max(limits[source], lastSequence);
  for (const gap of first.gaps) {
    if (gap.reason === "evicted" && cursorSequence(gap.resumeCursor) >= limits[gap.source])
      limits[gap.source] = 0;
    gaps.set(gap.resumeCursor, gap);
  }
  return limits;
}

async function exportLogs(params: LogsParams, read: ReadPage, output: string, signal: AbortSignal) {
  const progress = { output, written: 0 };
  const gaps = new Map<string, LogGap>();
  try {
    let page = await read(params);
    const { until, deviceId, sources, state, unclassified } = page;
    const limits = exportLimits(page, gaps);
    const checked = { app: 0, system: 0 };
    signal.throwIfAborted();
    await using file = await open(output, "wx", 0o600);
    for (;;) {
      await writePage(file, page.entries, signal, progress);
      if (!page.hasMore) break;
      const through = cursorSequence(page.endCursor);
      for (const source of ["app", "system"] as const)
        checked[source] = Math.max(checked[source], through, page.filteredThrough?.[source] ?? 0);
      page = await read({ ...resume(params, page), until });
      let evicted = false;
      for (const gap of page.gaps) {
        if (gaps.has(gap.resumeCursor)) continue;
        if (gap.reason === "evicted") {
          if (
            limits[gap.source] <= checked[gap.source] ||
            cursorSequence(gap.resumeCursor) <= checked[gap.source]
          )
            continue;
          evicted = true;
        }
        gaps.set(gap.resumeCursor, gap);
      }
      if (evicted) throw new RpcProtocolError("STALE_REF", "Logs were evicted during export");
    }
    await file.sync();
    signal.throwIfAborted();
    return {
      ...progress,
      complete: true,
      endCursor: page.endCursor,
      gaps: [...gaps.values()],
      deviceId,
      state,
      sources,
      unclassified,
    };
  } catch (error) {
    const failure: unknown = signal.aborted ? signal.reason : error;
    const rpc = failure instanceof RpcProtocolError ? failure : undefined;
    const { gaps: reported, ...data } = rpc?.data ?? {};
    if (Array.isArray(reported)) {
      for (const gap of reported) {
        if (checkSchema(LogGapSchema, gap)) gaps.set(gap.resumeCursor, gap);
      }
    }
    const code =
      rpc?.code ??
      (failure instanceof Error && "code" in failure && failure.code === "EEXIST"
        ? "INVALID_ARGS"
        : "INTERNAL");
    const message = failure instanceof Error ? failure.message : String(failure);
    throw new RpcProtocolError(code, message, {
      ...data,
      ...progress,
      ...(gaps.size && { gaps: [...gaps.values()] }),
      complete: false,
    });
  }
}

export async function streamLogs(
  args: LogCommand,
  session: CommandSession,
  success: (data: JsonValue) => CliRunResult,
  failure: (error: RpcProtocolError) => CliRunResult,
): Promise<CliRunResult> {
  const { params, timeoutMs } = parseLogs(args);
  const controller = new AbortController();
  const { signal } = controller;
  const stop = (error: Error) => {
    controller.abort(error);
    session.close();
  };
  const cancel = () => stop(new RpcProtocolError("DISCONNECTED", "Log operation cancelled"));
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  for (const name of signals) process.on(name, cancel);
  const read: ReadPage = async (params) => {
    signal.throwIfAborted();
    return session.readLogs({ params, timeoutMs });
  };
  try {
    if (args.path === "logs export")
      return success(await exportLogs(params, read, resolve(args.values.output), signal));
    process.stdout.once("error", stop);
    await followLogs(
      params,
      read,
      params.wait ?? args.values.timeout,
      (page) => success(page).stdout,
      signal,
    );
    return { exitCode: SUCCESS_EXIT_CODE, stdout: "" };
  } catch (error) {
    if (args.path !== "logs" || !signal.aborted) throw error;
    const reason = signal.reason;
    if (isClosedPipe(reason))
      return { exitCode: ERROR_EXIT_CODES.DISCONNECTED, stdout: "", interrupted: true };
    if (reason instanceof RpcProtocolError) return { ...failure(reason), interrupted: true };
    throw reason;
  } finally {
    process.stdout.off("error", stop);
    for (const name of signals) process.off(name, cancel);
  }
}
