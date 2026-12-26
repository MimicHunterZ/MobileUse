import { addAbortListener } from "node:events";
import type { LogsParams, LogsResult, Platform } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, matchesApp } from "../session/registry.ts";
import type { LogBudget } from "./buffer.ts";
import type { LogSink, LogStream } from "./platform/types.ts";
import { isProbe, LogProbe } from "./probe.ts";
import { readLogs, validateLogQuery } from "./query.ts";
import { type LogRange, LogWindow } from "./window.ts";

interface Binding {
  app: ConnectedApp;
  disconnect: Disposable;
  probe?: LogProbe;
}

type ResolveApp = (signal: AbortSignal) => Promise<ConnectedApp>;

export class DeviceLogs {
  private readonly window: LogWindow;
  private readonly bindings = new Map<number, Binding>();
  private readonly shutdown = new AbortController();
  private readonly open: (sink: LogSink) => LogStream;
  private readonly platform: Platform;
  private readonly probeTimeout: number;
  private stream: LogStream | undefined;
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
    this.window.update(undefined, "unavailable", "No confirmed platform log stream");
  }

  private openStream() {
    const { window } = this;
    window.update(undefined, "starting");
    const stream = this.open({
      onRecord: (record, owner) => {
        if (stream !== this.stream) return;
        const target = owner === "app" ? this.bindings.get(record.pid) : undefined;
        if (isProbe(this.platform, record)) {
          target?.probe?.accept(record.message);
          return;
        }
        if (target) window.append(target.app.sessionId, record);
        else if (owner === "system") window.append(undefined, record);
        else window.unclassified++;
      },
      onLoss: (reason, source) => {
        if (stream === this.stream) this.loss(reason, source);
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

  private loss(reason: string, source: "system" | number | undefined) {
    if (typeof source === "number") {
      const selected = this.bindings.get(source);
      if (selected) this.window.gap(selected.app.sessionId, "loss", reason);
      return;
    }
    this.window.gap(undefined, "loss", reason);
    if (source === "system") return;
    for (const { app } of this.bindings.values()) this.window.gap(app.sessionId, "loss", reason);
  }

  private start(binding: Binding) {
    let stream = this.stream;
    if (!stream) {
      try {
        stream = this.openStream();
      } catch (error) {
        this.unavailable(error instanceof Error ? error.message : String(error));
        return;
      }
      for (const other of this.bindings.values()) {
        if (other === binding) continue;
        other.probe = new LogProbe(other.app, stream, this.window);
        this.observe(other.probe);
      }
    }
    if (this.window.state(undefined) === "unavailable") this.window.update(undefined, "starting");
    binding.probe ??= new LogProbe(binding.app, stream, this.window);
    return binding.probe;
  }

  private stopStream() {
    const stream = this.stream;
    this.stream = undefined;
    stream?.close();
  }

  deviceDisconnected() {
    if (this.window.state(undefined) === "idle" || this.shutdown.signal.aborted) return;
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
    void probe
      .confirm(this.shutdown.signal, Date.now() + this.probeTimeout)
      .then(() => this.checkSystem());
  }

  select(app: ConnectedApp) {
    if (this.shutdown.signal.aborted || app.connection.isClosed) return;
    const binding = this.attach(app);
    if (binding.probe && this.window.state(app.sessionId) !== "unavailable") return;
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

  private position(sessionId?: string) {
    const { window } = this;
    const range: LogRange = {
      scope: sessionId ? "app" : "all",
      sessionId,
      after: window.tail,
      since: 0,
    };
    return window.result(range, window.tail, window.tail);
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
    const { since, waitMs } = validateLogQuery(params);
    if (params.clear) {
      window.clear();
      return this.position();
    }
    const deadline = Date.now() + Math.max(1, timeoutMs - 200);
    const current = window.guard(active);
    if (params.mark) {
      const app = await resolve(active);
      current();
      const binding = this.attach(app);
      const probe = this.start(binding);
      if (probe) await probe.confirm(active, deadline);
      this.checkSystem();
      current();
      const result = this.position(app.sessionId);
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
    const scope = params.scope ?? "app";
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
    return readLogs(window, {
      range: { scope, sessionId, after: after?.sequence ?? 0, since },
      params,
      requestId,
      ...(reply && { reply }),
      deadline: Math.min(deadline, Date.now() + waitMs),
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
