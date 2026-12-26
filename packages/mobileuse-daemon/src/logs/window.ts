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
import { type ChannelId, type LogBudget, LogBuffer, unboundApp } from "./buffer.ts";
import { LogDelivery } from "./delivery.ts";
import { LogGaps, mergeGaps } from "./gaps.ts";
import type { PlatformLog } from "./platform/types.ts";

type Session = string | undefined;
type LogTarget = Pick<Extract<LogSource, { sessionId: string }>, "appId" | "sessionId" | "pid">;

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

type PageHistory = ReturnType<LogGaps["snapshot"]>;
type Eviction = { source: LogEntry["source"]; at: number; received: number };
type OnEviction = (channel: ChannelId, gap: Eviction, read: () => LogEntry) => void;

export class LogWindow {
  readonly deviceId: string;
  readonly delivery = new LogDelivery();
  unclassified = 0;
  private readonly windowId = randomBytes(12).toString("hex");
  private generation = 0;
  private coverageReason: string | undefined;
  private sequence = 0;
  private readonly channels = new Map<ChannelId, Channel>();
  private readonly readers = new Set<() => void>();
  private readonly evicted = new Map<LogEntry["source"], Eviction>();
  private readonly readersInProgress = new Set<OnEviction>();
  private notifying = false;
  private readonly buffer: LogBuffer;

  constructor(deviceId: string, budget: LogBudget) {
    this.deviceId = deviceId;
    this.channels.set(undefined, new Channel({ source: "system", state: "idle", lastSequence: 0 }));
    this.channels.set(unboundApp, new Channel({ source: "app", state: "idle", lastSequence: 0 }));
    this.buffer = new LogBuffer(budget, (session, at, received, read) => {
      const gap: Eviction = { source: session ? "app" : "system", at, received };
      this.evicted.set(gap.source, gap);
      for (const notify of this.readersInProgress) notify(session, gap, read);
    });
  }

  get tail() {
    return this.sequence;
  }
  get streamState(): LogState {
    return this.channel(unboundApp).source.state;
  }

  confirmDeviceStream(start: number) {
    const { source } = this.channel(unboundApp);
    if (source.state !== "starting") return;
    source.state = "active";
    const system = this.channel(undefined).source;
    if (system.lastSequence > start) system.state = "active";
    this.notify();
  }

  private channel(sessionId: ChannelId): Channel {
    const channel = this.channels.get(sessionId);
    if (!channel) throw new RpcProtocolError("STALE_REF", "Unknown log session");
    return channel;
  }

  targets(): LogTarget[] {
    const targets: LogTarget[] = [];
    for (const { source } of this.channels.values()) {
      if ("sessionId" in source) targets.push(source);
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
    const previous = channel.source.state;
    const source = { ...channel.source, state };
    if (reason) source.reason = reason;
    else delete source.reason;
    channel.source = source;
    if (!sessionId) {
      const apps = this.channel(unboundApp);
      apps.source = { ...source, source: "app", lastSequence: apps.source.lastSequence };
    }
    if (state === "disconnected") this.gap(sessionId, "disconnected", reason);
    else if (state === "unavailable" || (sessionId && state === "active" && previous !== "active"))
      this.gap(sessionId, "unconfirmed", reason);
    else this.notify();
  }

  systemCoverage(reason: string | undefined) {
    const { source } = this.channel(undefined);
    if (source.state !== "starting" && source.state !== "active") return;
    if (reason === this.coverageReason) return;
    const message = reason ?? this.coverageReason;
    this.coverageReason = reason;
    this.gap(undefined, "loss", message);
  }

  gap(sessionId: ChannelId, reason: Exclude<LogGap["reason"], "evicted">, message?: string) {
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

  append(sessionId: ChannelId, log: PlatformLog) {
    const channel = this.channel(sessionId);
    const { source } = channel;
    if (
      source.source === "system" &&
      source.state === "starting" &&
      this.streamState === "active"
    ) {
      source.state = "active";
    }
    const replaying = !("sessionId" in source) && source.state === "starting";
    const consoleOnly = sessionId === unboundApp && log.stdio && source.state === "unavailable";
    if (source.state !== "active" && !replaying && !consoleOnly) return;
    const received = Date.now();
    const metadata = {
      ...log,
      sequence: ++this.sequence,
      receivedAt: new Date(received).toISOString(),
    };
    const entry: LogEntry =
      "sessionId" in source
        ? { ...metadata, source: "app", appId: source.appId, sessionId: source.sessionId }
        : source.source === "system"
          ? { ...metadata, source: "system" }
          : { ...metadata, source: "app" };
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
      const { state, reason, lastSequence } = channel.source;
      const evicted = lastSequence > sequence && (this.evicted.get("app")?.at ?? 0) > sequence;
      if (
        source.state !== "active" ||
        state !== "active" ||
        evicted ||
        channel.gaps.hasAfter(sequence)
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

  position(sessionId: Session) {
    const range: LogRange = {
      scope: sessionId ? "app" : "all",
      sessionId,
      after: this.tail,
      since: 0,
    };
    return this.page(range, this.tail, [], undefined).result(this.tail);
  }

  get retainedBytes() {
    return this.buffer.bytes + this.buffer.size;
  }

  page(
    range: LogRange,
    until: number,
    previous: LogGap[],
    matchesExport: ((entry: LogEntry) => boolean) | undefined,
  ) {
    const { scope, sessionId, after, since } = range;
    const target = scope === "app" ? sessionId : undefined;
    const sessions = scope === "all" ? this.channels.keys() : [target];
    const sources: LogSource[] = [];
    const histories = new Map<ChannelId, PageHistory>();
    const evicted = new Map(this.evicted);
    const filteredThrough = { app: 0, system: 0 };
    for (const session of sessions) {
      const channel = this.channel(session);
      const source = { ...channel.source };
      if (this.coverageReason && !("sessionId" in source)) source.reason ??= this.coverageReason;
      sources.push(source);
      histories.set(session, channel.gaps.snapshot(range));
    }
    const state = scope === "all" ? this.streamState : this.state(target);
    const header = {
      deviceId: this.deviceId,
      state,
      sources,
      unclassified: this.unclassified,
      until: this.cursor(until, sessionId),
    };
    const result = (end: number): LogsResult => {
      const gaps: LogGap[] = [];
      for (const { source, at, received } of evicted.values()) {
        if (scope !== "all" && scope !== source) continue;
        if (end === after || at <= after || received < since) continue;
        const gap = { reason: "evicted", resumeCursor: this.cursor(at, target) } as const;
        if (source === "system") gaps.push({ ...gap, source });
        else
          gaps.push({
            ...gap,
            source,
            ...(target && { sessionId: target }),
            message: "Older logs in the shared app buffer may be missing",
          });
      }
      for (const [session, history] of histories) {
        for (const { reason, at, message } of history(end)) {
          if (session === unboundApp) {
            gaps.push({
              source: "app",
              reason: "loss",
              resumeCursor: this.cursor(at, undefined),
              ...(message && { message }),
            });
            continue;
          }
          const resumeCursor = this.cursor(at, session);
          const gap = { reason, resumeCursor, ...(message && { message }) };
          gaps.push(
            session ? { ...gap, source: "app", sessionId: session } : { ...gap, source: "system" },
          );
        }
      }
      return {
        ...header,
        ...((filteredThrough.app > end || filteredThrough.system > end) && { filteredThrough }),
        gaps: mergeGaps(previous, gaps),
        entries: [],
        hasMore: end < until,
        endCursor: this.cursor(end, sessionId),
      };
    };
    const recordUnreadEviction = (gap: Eviction) => {
      evicted.set(gap.source, gap);
      if (matchesExport) progress.missed = true;
    };
    const progress = {
      scanned: after,
      missed: false,
      deferMatch: ({ source, sequence }: LogEntry) => {
        const gap = this.evicted.get(source);
        if (gap && gap.at >= sequence) recordUnreadEviction(gap);
      },
      [Symbol.dispose]: () => this.readersInProgress.delete(onEviction),
    };
    const onEviction: OnEviction = (session, gap, read) => {
      if (gap.at <= progress.scanned || gap.at > until || gap.received < since) return;
      if (progress.missed || !histories.has(session)) return;
      if (matchesExport && !matchesExport(read())) {
        // The other FIFO may still have a page of matches before this position.
        filteredThrough[gap.source] = gap.at;
        return;
      }
      recordUnreadEviction(gap);
    };
    if (after < until) this.readersInProgress.add(onEviction);
    return { result, rows: this.buffer.read(after, until, since, histories), progress };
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
    this.evicted.clear();
    for (const [session, channel] of this.channels) {
      if (channel.source.state === "disconnected" && typeof session === "string")
        this.channels.delete(session);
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
