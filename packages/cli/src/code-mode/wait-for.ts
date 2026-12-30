import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import type { TreeGetParams } from "@mimichunterz/mobileuse-protocol";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { scriptOptions } from "../argv.ts";
import { raceSignal } from "../execute.ts";
import type { Execution } from "./execution.ts";
import { isThenable, type Snapshot, snapshot } from "./snapshot.ts";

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

function attachCallSite(error: RpcProtocolError, site: Error): RpcProtocolError {
  if (site.stack) {
    error.stack = site.stack.replace(/^Error/, () => `${error.name}: ${error.message}`);
  }
  return error;
}

export async function waitFor<T>(
  execution: Execution,
  args: [resolve: (snapshot: Snapshot) => T, options?: WaitForOptions | undefined],
): Promise<WaitForResult<T>> {
  const site = new Error();
  const { resolve, treeOptions, timeoutMs, intervalMs, signal } = parseWaitForArgs(execution, args);

  return execution.track(async () => {
    execution.assertOpen();
    if (signal?.aborted) throw signal.reason;

    const timeoutError = () =>
      attachCallSite(
        new RpcProtocolError("TIMEOUT", `waitFor timed out after ${timeoutMs}ms`),
        site,
      );
    const stop = new AbortController();
    const abortWith = (reason: unknown) => {
      if (!stop.signal.aborted) stop.abort(reason);
    };

    const onUserAbort = () => abortWith(signal?.reason);
    const onSessionClose = () =>
      abortWith(
        attachCallSite(new RpcProtocolError("DISCONNECTED", "Command session is closed"), site),
      );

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
        const value: Awaited<T> = isThenable(outcome)
          ? await raceSignal(Promise.resolve(outcome), stop.signal)
          : // Non-thenable T is already resolved, matching Awaited<T>.
            (outcome as Awaited<T>);
        if (stop.signal.aborted) throw stop.signal.reason;

        // shouldRetry excludes undefined, null, false and [], which TS cannot narrow on generic Awaited<T>.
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
