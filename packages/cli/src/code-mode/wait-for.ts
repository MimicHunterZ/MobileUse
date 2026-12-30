import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import type { TreeGetParams } from "@mimichunterz/mobileuse-protocol";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { scriptOptions } from "../argv.ts";
import type { Execution } from "./execution.ts";
import { type Snapshot, snapshot } from "./snapshot.ts";

const DEFAULT_WAIT_INTERVAL = "250ms";

export type WaitForOptions = Pick<TreeGetParams, "device" | "app" | "lock"> & {
  ref?: string;
  timeout?: string;
  interval?: string;
  signal?: AbortSignal;
};

export type WaitForResult<T> = Exclude<Awaited<T>, undefined | null | false | readonly []>;

function parseWaitDuration(raw: unknown, field: "timeout" | "interval"): number {
  if (typeof raw !== "string") {
    throw new RpcProtocolError("INVALID_ARGS", `Invalid waitFor option ${field}`);
  }
  const ms = parseDurationMs(raw, field);
  if (ms > MAX_RPC_TIMEOUT_MS) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `waitFor ${field} must not exceed ${MAX_RPC_TIMEOUT_MS}ms`,
    );
  }
  return ms;
}

function shouldRetry(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === false ||
    (Array.isArray(value) && value.length === 0)
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    typeof Reflect.get(value, "then") === "function"
  );
}

function raceAbort<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  const wrapped = Promise.resolve(promise);
  if (signal.aborted) {
    void wrapped.catch(() => {});
    return Promise.reject(signal.reason);
  }
  const raced = Promise.withResolvers<T>();
  const onAbort = () => raced.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  wrapped.then(
    (value) => {
      signal.removeEventListener("abort", onAbort);
      raced.resolve(value);
    },
    (error) => {
      signal.removeEventListener("abort", onAbort);
      raced.reject(error);
    },
  );
  return raced.promise;
}

function sleepUntil(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(signal.reason);
  const done = Promise.withResolvers<void>();
  const onAbort = () => {
    clearTimeout(timer);
    done.reject(signal.reason);
  };
  const timer = setTimeout(() => {
    signal.removeEventListener("abort", onAbort);
    done.resolve();
  }, ms);
  signal.addEventListener("abort", onAbort, { once: true });
  return done.promise;
}

function parseWaitForArgs<T>(
  execution: Execution,
  args: [resolve: (snapshot: Snapshot) => T, options?: WaitForOptions | undefined],
): {
  resolve: (snapshot: Snapshot) => T;
  treeOptions: Record<string, unknown>;
  timeoutMs: number;
  intervalMs: number;
  signal: AbortSignal | undefined;
} {
  if (args.length < 1 || args.length > 2) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Expected resolve function and optional options for waitFor",
    );
  }
  const [resolve, ...rest] = args;
  if (typeof resolve !== "function") {
    throw new RpcProtocolError("INVALID_ARGS", "waitFor requires a resolve function");
  }
  const options = scriptOptions("waitFor", rest);
  const { timeout, interval, signal, ...treeOptions } = options;
  const timeoutMs = parseWaitDuration(
    timeout !== undefined ? timeout : execution.defaultTimeout,
    "timeout",
  );
  const intervalMs = parseWaitDuration(
    interval !== undefined ? interval : DEFAULT_WAIT_INTERVAL,
    "interval",
  );
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new RpcProtocolError("INVALID_ARGS", "Invalid waitFor option signal");
  }
  execution.validateTreeOptions(treeOptions);
  return {
    resolve,
    treeOptions,
    timeoutMs,
    intervalMs,
    signal,
  };
}

export async function waitFor<T>(
  execution: Execution,
  args: [resolve: (snapshot: Snapshot) => T, options?: WaitForOptions | undefined],
): Promise<WaitForResult<T>> {
  const { resolve, treeOptions, timeoutMs, intervalMs, signal } = parseWaitForArgs(execution, args);

  return execution.track(async () => {
    execution.assertOpen();
    if (signal?.aborted) throw signal.reason;

    const timeoutError = () =>
      new RpcProtocolError("TIMEOUT", `waitFor timed out after ${timeoutMs}ms`);
    const stop = new AbortController();
    const abortWith = (reason: unknown) => {
      if (!stop.signal.aborted) stop.abort(reason);
    };

    const onUserAbort = () => abortWith(signal?.reason);
    const onSessionClose = () =>
      abortWith(new RpcProtocolError("DISCONNECTED", "Command session is closed"));

    signal?.addEventListener("abort", onUserAbort, { once: true });
    execution.closedSignal.addEventListener("abort", onSessionClose, { once: true });
    const deadlineMs = Date.now() + timeoutMs;
    const deadlineTimer = setTimeout(() => abortWith(timeoutError()), timeoutMs);

    try {
      while (true) {
        if (stop.signal.aborted) throw stop.signal.reason;
        const remaining = deadlineMs - Date.now();
        if (remaining <= 0) throw timeoutError();

        const current = await snapshot(execution, [treeOptions], {
          signal: stop.signal,
          timeoutMs: remaining,
        });
        if (stop.signal.aborted) throw stop.signal.reason;

        const outcome = resolve(current);
        const value = isThenable(outcome) ? await raceAbort(outcome, stop.signal) : outcome;
        if (stop.signal.aborted) throw stop.signal.reason;

        if (!shouldRetry(value)) return value as WaitForResult<T>;

        if (deadlineMs - Date.now() <= 0) throw timeoutError();
        await sleepUntil(intervalMs, stop.signal);
      }
    } finally {
      clearTimeout(deadlineTimer);
      signal?.removeEventListener("abort", onUserAbort);
      execution.closedSignal.removeEventListener("abort", onSessionClose);
    }
  });
}
