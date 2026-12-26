import { randomUUID } from "node:crypto";
import { addAbortListener } from "node:events";
import {
  DEFAULT_LOG_SCOPE,
  type LogsParams,
  type LogsResult,
  type Platform,
} from "@mimichunterz/mobileuse-protocol";
import {
  RPC_RECEIPT_MARGIN_MS,
  RpcProtocolError,
  type RpcReplyOptions,
} from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, matchesApp } from "../session/registry.ts";
import { type LogBudget, unboundApp } from "./buffer.ts";
import type { LogSink, LogStream } from "./platform/types.ts";
import { LogProbe, probeId } from "./probe.ts";
import { readLogs, validateLogQuery } from "./query.ts";
import { LogWindow } from "./window.ts";

interface Binding {
  app: ConnectedApp;
  disconnect: Disposable;
  probe?: LogProbe;
}

type ResolveApp = (signal: AbortSignal) => Promise<ConnectedApp>;

export class DeviceLogs {
  private readonly window: LogWindow;
  private readonly bindings = new Map<number, Binding>();
  private readonly observing = new Set<LogProbe>();
  private readonly shutdown = new AbortController();
  private readonly open: (sink: LogSink) => LogStream;
  private readonly platform: Platform;
  private readonly probeTimeout: number;
  private stream: LogStream | undefined;
  private lastDeviceTime: string | undefined;
  private replaying = false;
  private readonly closing = new Set<Promise<void>>();

  constructor(
    deviceId: string,
    platform: Platform,
    budget: LogBudget,
    open: (sink: LogSink) => LogStream,
    probeTimeout: number,
  ) {
    this.window = new LogWindow(deviceId, budget);
    this.platform = platform;
    if (platform === "android") this.window.includeDeviceApps();
    this.open = open;
    this.probeTimeout = probeTimeout;
  }

  get deviceId() {
    return this.window.deviceId;
  }

  private attach(app: ConnectedApp) {
    const { connection, pid } = app;
    if (connection.isClosed)
      throw new RpcProtocolError("DISCONNECTED", "App closed during log discovery");
    const existing = this.bindings.get(pid);
    if (existing?.app === app) return existing;
    if (existing) this.detach(existing, "SDK session replaced");
    this.window.add(app);
    const binding: Binding = {
      app,
      disconnect: addAbortListener(connection.closedSignal, () =>
        this.detach(binding, "SDK session closed"),
      ),
    };
    this.bindings.set(pid, binding);
    return binding;
  }

  private detach(binding: Binding, reason: string) {
    const { app } = binding;
    if (this.bindings.get(app.pid) !== binding) return;
    this.bindings.delete(app.pid);
    binding.disconnect[Symbol.dispose]();
    binding.probe?.stop();
    this.window.update(app.sessionId, "disconnected", reason);
    this.checkSystem();
  }

  private checkSystem() {
    if (this.window.streamState !== "starting") return;
    for (const { app } of this.bindings.values()) {
      if (this.window.state(app.sessionId) === "starting") return;
    }
    if (this.platform === "android") this.replaying = false;
    else this.window.update(undefined, "unavailable", "No confirmed platform log stream");
  }

  private openStream() {
    const { window } = this;
    window.update(undefined, "starting");
    this.replaying = this.platform === "android";
    const marker = this.replaying ? randomUUID() : undefined;
    const stream = this.open({
      ...(marker && {
        history: {
          marker,
          ...(this.lastDeviceTime && { after: this.lastDeviceTime }),
          isReplaying: () => this.replaying,
        },
      }),
      onRecord: (record, owner) => {
        if (stream !== this.stream) return;
        if (marker) this.lastDeviceTime = record.deviceTime;
        const target = owner === "app" ? this.bindings.get(record.pid) : undefined;
        const id = probeId(this.platform, record);
        if (id) {
          if (id === marker && window.streamState === "starting") {
            this.replaying = false;
            window.update(undefined, "active");
          } else if (!marker || window.streamState === "active") target?.probe?.accept(id);
          return;
        }
        if (target && window.state(target.app.sessionId) === "active") {
          window.append(target.app.sessionId, record);
        } else if (owner === "system") {
          window.append(undefined, record);
        } else if (marker) {
          if (!record.appId) window.unclassified++;
          window.append(unboundApp, record);
        } else if (!target) {
          window.unclassified++;
        }
      },
      onLoss: (reason, source) => {
        if (stream === this.stream) this.loss(reason, source);
      },
      onSystemCoverage: (reason) => {
        if (stream === this.stream) window.systemCoverage(reason);
      },
    });
    this.stream = stream;
    const closed = stream.closed.then(
      () => this.ended(stream, "Platform log stream ended"),
      (error: unknown) =>
        this.ended(stream, error instanceof Error ? error.message : String(error)),
    );
    this.closing.add(closed);
    void closed.then(() => this.closing.delete(closed));
    return stream;
  }

  private loss(reason: string, source: "system" | "unbound" | number | undefined) {
    if (source === "unbound") return this.window.gap(unboundApp, "loss", reason);
    if (typeof source === "number") {
      const selected = this.bindings.get(source);
      if (
        selected &&
        (this.platform !== "android" || this.window.state(selected.app.sessionId) === "active")
      )
        this.window.gap(selected.app.sessionId, "loss", reason);
      else if (this.platform === "android") this.window.gap(unboundApp, "loss", reason);
      return;
    }
    this.window.gap(undefined, "loss", reason);
    if (source === "system") return;
    for (const { app } of this.bindings.values()) this.window.gap(app.sessionId, "loss", reason);
  }

  private start(binding?: Binding) {
    let stream = this.stream;
    if (!stream) {
      try {
        stream = this.openStream();
      } catch (error) {
        if (error instanceof RpcProtocolError && error.code === "DISCONNECTED")
          this.deviceDisconnected();
        else this.unavailable(error instanceof Error ? error.message : String(error));
        return;
      }
      for (const other of this.bindings.values()) {
        if (other === binding) continue;
        other.probe = new LogProbe(other.app, stream, this.window);
        this.observe(other.probe);
      }
    } else if (this.window.streamState === "starting") {
      void stream.retryHistory?.().catch((error: unknown) => {
        if (stream === this.stream && this.window.streamState === "starting")
          this.window.gap(
            undefined,
            "unconfirmed",
            error instanceof Error ? error.message : String(error),
          );
      });
    }
    if (this.window.state(undefined) === "unavailable") this.window.update(undefined, "starting");
    if (!binding) return;
    binding.probe ??= new LogProbe(binding.app, stream, this.window);
    return binding.probe;
  }

  private async readHistory(signal: AbortSignal, deadline: number) {
    this.start();
    const current = this.window.guard(signal);
    while (this.window.streamState === "starting") {
      if (Date.now() >= deadline) {
        this.replaying = false;
        this.window.gap(undefined, "unconfirmed", "Android log history marker was not observed");
        return;
      }
      await this.window.wait(signal, deadline);
      current();
    }
  }

  private stopStream() {
    const stream = this.stream;
    this.stream = undefined;
    stream?.close();
  }

  deviceDisconnected() {
    if (this.shutdown.signal.aborted) return;
    this.stopStream();
    this.window.update(undefined, "disconnected", "Device disconnected");
    for (const binding of this.bindings.values()) this.detach(binding, "Device disconnected");
  }

  private ended(stream: LogStream, message: string) {
    if (stream !== this.stream) return;
    this.stream = undefined;
    this.unavailable(message);
  }

  private unavailable(message: string) {
    this.window.update(undefined, "unavailable", message);
    for (const binding of this.bindings.values()) {
      binding.probe?.stop();
      delete binding.probe;
      this.window.update(binding.app.sessionId, "unavailable", message);
    }
  }

  private observe(probe: LogProbe) {
    if (this.observing.has(probe)) return;
    this.observing.add(probe);
    void probe.confirm(this.shutdown.signal, Date.now() + this.probeTimeout).then(() => {
      this.observing.delete(probe);
      this.checkSystem();
    });
  }

  select(app: ConnectedApp) {
    if (this.shutdown.signal.aborted || app.connection.isClosed) return;
    const binding = this.attach(app);
    if (this.window.state(app.sessionId) === "active") return;
    const probe = this.start(binding);
    if (probe) this.observe(probe);
  }

  checkpoint(app: ConnectedApp) {
    if (this.shutdown.signal.aborted || this.bindings.get(app.pid)?.app !== app) return;
    return this.window.checkpoint(app.sessionId);
  }

  private history(selector: string | undefined) {
    const { window } = this;
    const targets = window.targets().filter(matchesApp(window.deviceId, selector));
    if (targets.length > 1)
      throw new RpcProtocolError(
        "AMBIGUOUS",
        "Multiple log sessions match; specify an app and PID or use a cursor",
        {
          apps: targets.map(({ appId, pid, sessionId }) => ({
            target: `${appId}:${pid}`,
            sessionId,
            after: window.cursor(0, sessionId),
          })),
        },
      );
    return targets[0]?.sessionId;
  }

  async query(
    params: LogsParams,
    timeoutMs: number,
    signal: AbortSignal,
    requestId: string,
    resolve: ResolveApp,
    reply?: RpcReplyOptions,
  ): Promise<LogsResult> {
    const { window } = this;
    const active = AbortSignal.any([signal, this.shutdown.signal]);
    active.throwIfAborted();
    const { since, waitMs, matches } = validateLogQuery(params);
    const deadline = Date.now() + Math.max(1, timeoutMs - RPC_RECEIPT_MARGIN_MS);
    if (this.platform === "ios" && params.filter)
      throw new RpcProtocolError("UNSUPPORTED", "Logcat filters require Android");
    const current = window.guard(active);
    if (params.clear) {
      if (this.platform === "android") {
        await this.readHistory(active, deadline);
        current();
        const state = window.streamState;
        if (state !== "active") {
          const code =
            state === "starting"
              ? "TIMEOUT"
              : state === "disconnected"
                ? "DISCONNECTED"
                : "UNSUPPORTED";
          throw new RpcProtocolError(
            code,
            "Cannot clear Android logs before confirming device history",
            { state },
          );
        }
      }
      window.clear();
      return window.position(undefined);
    }
    if (params.mark) {
      const app = await resolve(active);
      current();
      const binding = this.attach(app);
      const probe = this.start(binding);
      if (probe) await probe.confirm(active, deadline);
      this.checkSystem();
      current();
      const result = window.position(app.sessionId);
      if (result.state === "starting") {
        result.state = "unavailable";
        result.sources = result.sources.map((source) => ({
          ...source,
          state: "unavailable",
          reason: "Log probe timed out",
        }));
      }
      return result;
    }
    const after = params.after ? window.parse(params.after) : undefined;
    const scope = params.scope ?? DEFAULT_LOG_SCOPE;
    let sessionId = after?.sessionId;
    if (scope === "app" && (!sessionId || params.app)) {
      sessionId = this.history(params.app);
      if (!sessionId) {
        const app = await resolve(active);
        current();
        this.select(app);
        sessionId = app.sessionId;
      }
    }
    if (this.platform === "android" && scope !== "app") {
      if (!params.continuation) {
        await this.readHistory(active, deadline - waitMs);
        current();
      } else if (!params.until && window.streamState === "starting") {
        this.start();
      }
    }
    return readLogs(window, {
      matches,
      range: { scope, sessionId, after: after?.sequence ?? 0, since },
      params,
      requestId,
      ...(reply && { reply }),
      deadline,
      waitMs,
      signal: active,
    });
  }

  async close() {
    this.shutdown.abort(new RpcProtocolError("LOCK_REQUIRED", "Device lock expired or released"));
    for (const binding of this.bindings.values()) this.detach(binding, "Device lock released");
    this.window.clear();
    this.stopStream();
    await Promise.all(this.closing);
  }
}
