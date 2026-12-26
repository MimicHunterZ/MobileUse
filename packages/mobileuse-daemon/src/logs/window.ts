import { randomBytes } from "node:crypto";
import { addAbortListener } from "node:events";
import type {
  InputLogs,
  LogEntry,
  LogGap,
  LogScope,
  LogSource,
  LogState,
  LogsResult,
} from "@mimichunterz/mobileuse-protocol";
import { formatLogCursor, parseLogCursor } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type LogBudget, LogBuffer } from "./buffer.ts";
import { LogDelivery } from "./delivery.ts";
import { LogGaps } from "./gaps.ts";
import type { PlatformLog } from "./platform/types.ts";

type Session = string | undefined;
export type LogTarget = Pick<Extract<LogSource, { source: "app" }>, "appId" | "sessionId" | "pid">;

class Channel {
  source: LogSource;
  readonly gaps = new LogGaps();
  errors = 0;
  warnings = 0;
  constructor(source: LogSource) {
    this.source = source;
  }
}

export interface LogRange {
  scope: LogScope;
  sessionId: Session;
  after: number;
  since: number;
}

type Eviction = (session: Session, sequence: number, received: number) => void;

export class LogWindow {
  readonly deviceId: string;
  readonly delivery = new LogDelivery();
  unclassified = 0;
  private readonly windowId = randomBytes(12).toString("hex");
  private generation = 0;
  private readable = false;
  private sequence = 0;
  private readonly channels = new Map<Session, Channel>();
  private readonly readers = new Set<() => void>();
  private readonly evictions = new Set<Eviction>();
  private notifying = false;
  private readonly buffer: LogBuffer;

  constructor(deviceId: string, budget: LogBudget) {
    this.deviceId = deviceId;
    this.channels.set(undefined, new Channel({ source: "system", state: "idle", lastSequence: 0 }));
    this.buffer = new LogBuffer(budget, (session, at, received) => {
      this.channel(session).gaps.evict(at, received);
      for (const notify of this.evictions) notify(session, at, received);
    });
  }

  get tail() {
    return this.sequence;
  }
  get streamState(): LogState {
    return this.readable ? "active" : this.state(undefined);
  }

  confirm(sessionId: string) {
    this.update(sessionId, "active");
    if (this.readable) return;
    this.readable = true;
    this.gap(undefined, "unconfirmed");
  }

  private channel(sessionId: Session): Channel {
    const channel = this.channels.get(sessionId);
    if (!channel) throw new RpcProtocolError("STALE_REF", "Unknown log session");
    return channel;
  }

  targets(): LogTarget[] {
    const targets: LogTarget[] = [];
    for (const { source } of this.channels.values()) {
      if (source.source === "app") targets.push(source);
    }
    return targets;
  }

  add({ appId, pid, sessionId }: LogTarget) {
    if (!this.channels.has(sessionId)) {
      this.channels.set(
        sessionId,
        new Channel({ source: "app", appId, pid, sessionId, state: "starting", lastSequence: 0 }),
      );
    }
  }

  state(sessionId: Session) {
    return this.channel(sessionId).source.state;
  }

  update(sessionId: Session, state: LogState, reason?: string) {
    const channel = this.channel(sessionId);
    if (!sessionId && state !== "active") this.readable = false;
    const previous = channel.source.state;
    const source = { ...channel.source, state };
    if (reason) source.reason = reason;
    else delete source.reason;
    channel.source = source;
    if (state === "disconnected") this.gap(sessionId, "disconnected", reason);
    else if (state === "unavailable" || (sessionId && state === "active" && previous !== "active"))
      this.gap(sessionId, "unconfirmed", reason);
    else this.notify();
  }

  gap(sessionId: Session, reason: Exclude<LogGap["reason"], "evicted">, message?: string) {
    this.channel(sessionId).gaps.add(
      reason,
      {
        at: ++this.sequence,
        received: Date.now(),
        ...(message && { message }),
      },
      this.buffer,
    );
    this.notify();
  }

  append(sessionId: Session, log: PlatformLog) {
    if (!sessionId && this.readable && this.state(undefined) === "starting") {
      this.update(undefined, "active");
    }
    const channel = this.channel(sessionId);
    const { source } = channel;
    if (source.state !== "active") return;
    const received = Date.now();
    const metadata = {
      ...log,
      sequence: ++this.sequence,
      receivedAt: new Date(received).toISOString(),
    };
    const entry: LogEntry =
      source.source === "system"
        ? { ...metadata, source: "system" }
        : { ...metadata, source: "app", appId: source.appId, sessionId: source.sessionId };
    if (!this.buffer.append(entry, received)) {
      this.gap(sessionId, "loss", "Log entry exceeds the configured buffer capacity");
      return;
    }
    source.lastSequence = entry.sequence;
    if (entry.level === "warn") channel.warnings++;
    if (entry.level === "error" || entry.level === "fatal") channel.errors++;
    this.notify();
  }

  checkpoint(sessionId: string): () => InputLogs {
    const channel = this.channel(sessionId);
    const { source, errors, warnings } = channel;
    const sequence = this.sequence;
    const version = this.generation;
    const cursor = this.cursor(sequence, sessionId);
    return () => {
      if (version !== this.generation)
        return { cursor, state: "unavailable", reason: "Log window closed or cleared" };
      const { state, reason } = channel.source;
      if (
        source.state !== "active" ||
        state !== "active" ||
        this.gaps(channel, sequence, this.sequence, 0).length
      ) {
        return { cursor, state, reason: reason ?? "Log coverage incomplete during input" };
      }
      return {
        cursor,
        state,
        warnings: channel.warnings - warnings,
        errors: channel.errors - errors,
      };
    };
  }

  cursor(sequence: number, sessionId: Session) {
    return formatLogCursor(this.windowId, this.generation, sequence, sessionId);
  }

  guard(signal: AbortSignal) {
    const generation = this.generation;
    return () => {
      signal.throwIfAborted();
      this.checkGeneration(generation);
    };
  }

  private cleared() {
    return new RpcProtocolError("STALE_REF", "Log window was cleared", { reason: "cleared" });
  }

  private checkGeneration(generation: number) {
    if (generation !== this.generation) {
      throw this.cleared();
    }
  }

  parse(cursor: string) {
    const position = parseLogCursor(cursor);
    if (!position) throw new RpcProtocolError("INVALID_ARGS", "Invalid log cursor");
    if (position.windowId !== this.windowId) {
      throw new RpcProtocolError("STALE_REF", "Log cursor belongs to a different lock", {
        reason: "lock_changed",
      });
    }
    this.checkGeneration(position.generation);
    const { sequence, sessionId } = position;
    if (sequence > this.sequence)
      throw new RpcProtocolError("INVALID_ARGS", "Log cursor is ahead of the log window");
    this.channel(sessionId);
    return { sequence, sessionId };
  }

  private gaps(channel: Channel, after: number, until: number, since: number): LogGap[] {
    const result: LogGap[] = [];
    const { source } = channel;
    const sessionId = source.source === "app" ? source.sessionId : undefined;
    for (const { reason, at, message } of channel.gaps.between(after, until, since)) {
      const gap = { reason, resumeCursor: this.cursor(at, sessionId), ...(message && { message }) };
      result.push(sessionId ? { ...gap, source: "app", sessionId } : { ...gap, source: "system" });
    }
    return result;
  }

  private sessions({ scope, sessionId }: LogRange) {
    return scope === "all"
      ? new Set(this.channels.keys())
      : new Set([scope === "app" ? sessionId : undefined]);
  }

  result(range: LogRange, end: number, until: number): LogsResult {
    const sessions = this.sessions(range);
    const sources: LogSource[] = [];
    const gaps: LogGap[] = [];
    for (const session of sessions) {
      const channel = this.channel(session);
      sources.push({ ...channel.source });
      gaps.push(...this.gaps(channel, range.after, end, range.since));
    }
    const state =
      range.scope === "all"
        ? this.streamState
        : this.state(range.scope === "app" ? range.sessionId : undefined);
    return {
      deviceId: this.deviceId,
      state,
      sources,
      gaps,
      entries: [],
      hasMore: end < until,
      unclassified: this.unclassified,
      endCursor: this.cursor(end, range.sessionId),
      until: this.cursor(until, range.sessionId),
    };
  }

  get retainedBytes() {
    return this.buffer.bytes + this.buffer.size;
  }

  rows(range: LogRange, until: number) {
    return this.buffer.read(range.after, until, range.since, this.sessions(range));
  }

  watchExport(range: LogRange, until: number) {
    const sessions = this.sessions(range);
    const progress = {
      scanned: range.after,
      missed: false,
      [Symbol.dispose]: () => {
        this.evictions.delete(onEviction);
      },
    };
    const onEviction: Eviction = (session, sequence, received) => {
      if (
        sequence > progress.scanned &&
        sequence <= until &&
        received >= range.since &&
        sessions.has(session)
      ) {
        progress.missed = true;
      }
    };
    this.evictions.add(onEviction);
    return progress;
  }

  private notify() {
    if (!this.readers.size || this.notifying) return;
    this.notifying = true;
    setImmediate(() => {
      this.notifying = false;
      for (const ready of this.readers) ready();
      this.readers.clear();
    });
  }

  async wait(signal: AbortSignal, deadline: number) {
    signal.throwIfAborted();
    const change = Promise.withResolvers<void>();
    this.readers.add(change.resolve);
    const timer = setTimeout(change.resolve, Math.max(1, deadline - Date.now()));
    using _cancel = addAbortListener(signal, () => change.reject(signal.reason));
    try {
      await change.promise;
    } finally {
      this.readers.delete(change.resolve);
      clearTimeout(timer);
    }
  }

  clear() {
    this.generation++;
    this.delivery.reset(this.cleared());
    this.unclassified = 0;
    this.buffer.clear();
    for (const [session, channel] of this.channels) {
      if (channel.source.state === "disconnected" && session) this.channels.delete(session);
      else {
        channel.gaps.clear();
        channel.source.lastSequence = 0;
        channel.warnings = 0;
        channel.errors = 0;
      }
    }
    this.notify();
  }
}
