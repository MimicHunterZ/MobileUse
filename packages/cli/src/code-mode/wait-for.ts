import { addAbortListener } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { parseDurationMs } from "@mimichunterz/mobileuse-daemon/client";
import type { TreeGetParams } from "@mimichunterz/mobileuse-protocol";
import { MAX_RPC_TIMEOUT_MS, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { scriptOptions } from "../argv.ts";
import { raceSignal } from "../execute.ts";
import { attachCallSite, type Execution } from "./execution.ts";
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

export type WaitForArgs<T> = [
  resolve: (snapshot: Snapshot) => T,
  options?: WaitForOptions | undefined,
];

function parseWaitForArgs<T>(execution: Execution, args: WaitForArgs<T>) {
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
  const {
    timeout = execution.defaultTimeout,
    interval = DEFAULT_WAIT_INTERVAL,
    signal,
    ...treeOptions
  } = scriptOptions("waitFor", rest);
  const timeoutMs = parseWaitDuration(timeout, "timeout");
  const intervalMs = parseWaitDuration(interval, "interval");
  if (signal !== undefined && !(signal instanceof AbortSignal)) {
    throw new RpcProtocolError("INVALID_ARGS", "Invalid waitFor option signal");
  }
  execution.validateTreeOptions(treeOptions);
  return { resolve, treeOptions, timeoutMs, intervalMs, signal };
}

export async function waitFor<T>(
  execution: Execution,
  args: WaitForArgs<T>,
): Promise<WaitForResult<T>> {
  const site = new Error();
  const { resolve, treeOptions, timeoutMs, intervalMs, signal } = parseWaitForArgs(execution, args);

  return execution.track(async () => {
    execution.assertOpen();
    signal?.throwIfAborted();

    const timeoutError = () =>
      attachCallSite(
        new RpcProtocolError("TIMEOUT", `waitFor timed out after ${timeoutMs}ms`),
        site,
      );
    const stop = new AbortController();
    const active = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
    using _close = addAbortListener(execution.closedSignal, () =>
      stop.abort(
        attachCallSite(new RpcProtocolError("DISCONNECTED", "Command session is closed"), site),
      ),
    );
    const deadlineMs = Date.now() + timeoutMs;
    using _deadline = setTimeout(() => stop.abort(timeoutError()), timeoutMs);

    while (true) {
      active.throwIfAborted();
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) throw timeoutError();

      const current = await snapshot(execution, [treeOptions], {
        signal: active,
        timeoutMs: remaining,
      });
      active.throwIfAborted();

      const outcome = resolve(current);
      const value: Awaited<T> = isThenable(outcome)
        ? await raceSignal(Promise.resolve(outcome), active)
        : // Non-thenable T is already resolved, matching Awaited<T>.
          (outcome as Awaited<T>);
      active.throwIfAborted();

      // shouldRetry excludes undefined, null, false and [], which TS cannot narrow on generic Awaited<T>.
      if (!shouldRetry(value)) return value as WaitForResult<T>;

      if (deadlineMs - Date.now() <= 0) throw timeoutError();
      // Node wraps timer cancellation in AbortError. Scripts receive the original reason.
      await delay(intervalMs, undefined, { signal: active }).finally(() => active.throwIfAborted());
    }
  });
}
