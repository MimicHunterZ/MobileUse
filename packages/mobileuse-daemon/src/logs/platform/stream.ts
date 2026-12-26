import { fork } from "node:child_process";
import { extname } from "node:path";
import { setImmediate } from "node:timers/promises";
import type {
  LogAdapter,
  LogCommand,
  LogDecoder,
  LogIdentity,
  LogSink,
  LogStream,
  LogTarget,
} from "./types.ts";

interface Tracking {
  matches?: (record: LogIdentity) => boolean;
}

export function logSource(
  adapter: Pick<LogAdapter, "platform" | "systemProcess">,
  record: LogIdentity,
  target: Tracking | undefined,
) {
  if (target?.matches?.(record)) return record.pid;
  if (target && adapter.platform !== "android") return;
  return adapter.systemProcess(record);
}

export function openLogStream(adapter: LogAdapter, sink: LogSink) {
  const targets = new Map<number, Tracking>();
  const identify = (record: LogIdentity) => logSource(adapter, record, targets.get(record.pid));
  const decoder = adapter.decode(
    (record) => {
      const source = identify(record);
      if (typeof source === "number") return sink.onRecord(record, "app");
      if (source) return sink.onRecord({ ...record, process: source }, "system");
      sink.onRecord(record, "unknown");
    },
    (reason, record) => {
      if (!record) return sink.onLoss(reason);
      const source = identify(record);
      if (source !== undefined) sink.onLoss(reason, typeof source === "number" ? source : "system");
      else if (adapter.platform === "android") sink.onLoss(reason, "unbound");
    },
  );

  const channel = watchLogCommand(adapter, decoder);
  // A device-wide query can open the stream without starting an SDK probe.
  void channel.canProbe.catch(() => {});
  async function track(target: LogTarget, signal: AbortSignal) {
    const { pid } = target;
    if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Invalid log process ID");
    const active = AbortSignal.any([signal, channel.signal]);
    active.throwIfAborted();
    const slot: Tracking = {};
    const remove = () => {
      if (targets.get(pid) === slot) targets.delete(pid);
    };
    targets.set(pid, slot);
    active.addEventListener("abort", remove, { once: true });
    try {
      const matches = await adapter.identify(target, active);
      active.throwIfAborted();
      if (targets.get(pid) !== slot) throw new Error("Log target changed during verification");
      slot.matches = matches;
    } catch (error) {
      remove();
      active.removeEventListener("abort", remove);
      throw error;
    }
  }

  return { ...channel, track };
}

interface LogPipe extends Omit<LogStream, "track"> {
  readonly signal: AbortSignal;
}

export function watchLogCommand(adapter: LogCommand, decoder: LogDecoder): LogPipe {
  const stopped = new AbortController();
  const watcher = new URL(`./log-watch${extname(import.meta.filename)}`, import.meta.url);
  const child = fork(watcher, [adapter.platform, adapter.command, ...adapter.args], {
    execArgv: [],
    stdio: ["ignore", "pipe", "pipe", "ipc"],
  });
  const canProbe = Promise.withResolvers<void>();
  let timer = setTimeout(canProbe.resolve, 1000);
  let detail = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    detail = chunk.trim();
  });
  const exited = new Promise<void>((resolve) => {
    child.once("error", (error) => {
      detail = error.message;
      if (child.pid === undefined) resolve();
    });
    // Explicitly disconnecting a fork can suppress its close event. Drain stdout separately.
    child.once("exit", (code, signal) => {
      detail = detail || `exit ${signal ?? code}`;
      resolve();
    });
  });

  function close() {
    if (stopped.signal.aborted) return;
    stopped.abort();
    clearTimeout(timer);
    if (child.connected) child.disconnect();
  }

  async function consume() {
    try {
      if (!child.stdout) throw new Error("Missing platform log pipe");
      let first = true;
      for await (const chunk of child.stdout) {
        if (stopped.signal.aborted) continue;
        if (first) {
          first = false;
          clearTimeout(timer);
          if (adapter.platform === "ios") timer = setTimeout(canProbe.resolve, 10);
          else canProbe.resolve();
        }
        await decoder.push(chunk, stopped.signal);
        await setImmediate();
      }
      await exited;
      if (stopped.signal.aborted) return;
      decoder.finish();
      throw new Error(`${adapter.command} log stream ended (${detail})`);
    } finally {
      close();
      canProbe.reject(new Error("Log stream stopped before startup"));
      await exited;
    }
  }

  return { canProbe: canProbe.promise, closed: consume(), signal: stopped.signal, close };
}
