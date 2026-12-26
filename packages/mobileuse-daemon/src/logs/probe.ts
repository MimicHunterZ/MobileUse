import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import {
  LOGS_PROBE_ID_PATTERN,
  LOGS_PROBE_SUBSYSTEM,
  LOGS_PROBE_TAG,
  type LogsProbeParams,
  type Platform,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import type { ConnectedApp } from "../session/registry.ts";
import type { LogStream, PlatformLog } from "./platform/types.ts";
import type { LogWindow } from "./window.ts";

const markerId = new RegExp(LOGS_PROBE_ID_PATTERN);

export function probeId(platform: Platform, record: PlatformLog) {
  const dedicated =
    platform === "ios"
      ? record.subsystem === LOGS_PROBE_SUBSYSTEM && record.category === LOGS_PROBE_TAG
      : record.tag === LOGS_PROBE_TAG;
  if (!dedicated) return;
  // Android 7's shell log command appends a space after the last argument.
  const id =
    platform === "android" && (record.uid === 2000 || record.uid === 0)
      ? record.message.trimEnd()
      : record.message;
  return markerId.test(id) ? id : undefined;
}

export class LogProbe {
  private readonly app: ConnectedApp;
  private readonly window: LogWindow;
  private readonly stream: LogStream;
  private readonly waiting = new Map<() => void, number>();
  private tracking: AbortController | undefined;
  private pending: { id: string; expires: number } | undefined;
  private retry: NodeJS.Timeout | undefined;

  constructor(app: ConnectedApp, stream: LogStream, window: LogWindow) {
    this.app = app;
    this.stream = stream;
    this.window = window;
  }

  async confirm(signal: AbortSignal, deadline: number) {
    const { sessionId } = this.app;
    if (signal.aborted || this.window.state(sessionId) === "active") return;
    const waiter = Promise.withResolvers<void>();
    this.waiting.set(waiter.resolve, deadline);
    const timer = setTimeout(waiter.resolve, Math.max(1, deadline - Date.now()));
    using _abort = addAbortListener(signal, () => waiter.resolve());
    try {
      if (!this.tracking) {
        this.tracking = new AbortController();
        this.window.update(sessionId, "starting");
        void this.prepare(this.tracking.signal);
      }
      await waiter.promise;
    } finally {
      clearTimeout(timer);
      if (this.waiting.delete(waiter.resolve) && !this.waiting.size) {
        this.stop();
        this.window.update(
          sessionId,
          "unavailable",
          signal.aborted ? "Log probe cancelled" : "Log probe timed out",
        );
      }
    }
  }

  private async prepare(signal: AbortSignal) {
    try {
      await Promise.all([this.stream.canProbe, this.stream.track(this.app, signal)]);
      if (!signal.aborted) this.send(50);
    } catch (error) {
      if (!signal.aborted) this.fail(error);
    }
  }

  private hasReader(now: number) {
    for (const deadline of this.waiting.values()) {
      if (now < deadline) return true;
    }
    return false;
  }

  private send(delay: number) {
    const now = Date.now();
    if (!this.hasReader(now)) return;
    const id = randomUUID();
    this.pending = { id, expires: now + delay };
    this.retry = setTimeout(() => this.send(Math.min(delay * 2, 1000)), delay);
    try {
      this.app.connection.sendEvent(SdkMethod.LOGS_PROBE, { id } satisfies LogsProbeParams);
    } catch (error) {
      this.fail(error);
    }
  }

  accept(id: string) {
    if (this.pending?.id !== id || this.app.connection.isClosed || !this.tracking) return;
    const now = Date.now();
    if (now >= this.pending.expires || !this.hasReader(now)) return;
    this.window.update(this.app.sessionId, "active");
    this.finish();
  }

  private fail(error: unknown) {
    this.stop();
    this.window.update(
      this.app.sessionId,
      "unavailable",
      error instanceof Error ? error.message : String(error),
    );
  }

  private finish() {
    clearTimeout(this.retry);
    this.pending = undefined;
    for (const resolve of this.waiting.keys()) resolve();
    this.waiting.clear();
  }

  stop() {
    this.finish();
    this.tracking?.abort();
    this.tracking = undefined;
  }
}
