import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { LockManager } from "../lock-manager.ts";

interface InputRequest {
  lock?: string;
  device?: string;
  deadlineMs: number;
}

export interface InputExecutionContext {
  deviceId: string;
  signal: AbortSignal;
  checkActive(): void;
  remaining(): number;
}

export interface InputSubmission {
  deadlineMs: number;
  signal: AbortSignal;
  /** Called once, when input may reach the device. */
  onSubmit(): void;
}

export interface PreparedInput<T> {
  /** Watch only when losing this session should interrupt the input. */
  sessionSignal?: AbortSignal;
  checkBeforeSend(): void;
  /** Resolve only after successful sending and release; never replay. */
  send(options: InputSubmission): Promise<T>;
}

/** The caller can stop waiting before the device queue is allowed to advance. */
export async function executeInput<T>(
  locks: LockManager,
  params: InputRequest,
  timeoutMs: number,
  signal: AbortSignal,
  prepare: (context: InputExecutionContext) => Promise<PreparedInput<T>>,
): Promise<T> {
  const deadline = Math.min(params.deadlineMs, Date.now() + timeoutMs);
  let submitted = false;
  const interrupted = new AbortController();
  const active = AbortSignal.any([signal, interrupted.signal]);
  const timeout = new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
  const remaining = () => {
    const ms = deadline - Date.now();
    if (ms <= 0) throw timeout;
    return ms;
  };
  let timer: NodeJS.Timeout | undefined;
  let appSignal: AbortSignal | undefined;
  const disconnect = () => interrupted.abort(appSignal?.reason);
  let cancel!: () => void;
  const cancelled = new Promise<never>((_, reject) => {
    cancel = () => {
      // Use half the CLI receipt margin for release confirmation. The queue still awaits the backend.
      clearTimeout(timer);
      if (!submitted) reject(active.reason);
      else if (!signal.aborted) timer = setTimeout(() => reject(active.reason), 100);
    };
  });
  try {
    active.throwIfAborted();
    timer = setTimeout(() => interrupted.abort(timeout), remaining());
    active.addEventListener("abort", cancel, { once: true });
    const task = locks.enqueueLocked(params, active, async (deviceId, checkActive) => {
      const unwatch = locks.watchInput(params.lock, (err) => interrupted.abort(err));
      try {
        const input = await prepare({ deviceId, signal: active, checkActive, remaining });
        checkActive();
        input.checkBeforeSend();
        remaining();
        appSignal = input.sessionSignal;
        appSignal?.throwIfAborted();
        appSignal?.addEventListener("abort", disconnect, { once: true });
        active.throwIfAborted();
        const result = await input.send({
          deadlineMs: deadline,
          signal: active,
          onSubmit: () => {
            submitted = true;
          },
        });
        if (active.aborted || Date.now() >= deadline) {
          const reason = active.reason instanceof RpcProtocolError ? active.reason : timeout;
          throw new RpcProtocolError(reason.code, reason.message, { release: "confirmed" });
        }
        checkActive();
        return result;
      } finally {
        unwatch();
      }
    });
    return await Promise.race([task, cancelled]);
  } catch (error) {
    const cause =
      error instanceof RpcProtocolError
        ? error
        : new RpcProtocolError("INTERNAL", error instanceof Error ? error.message : String(error));
    if (!submitted || cause.data?.delivery === "not_sent") {
      throw new RpcProtocolError(cause.code, cause.message, {
        ...cause.data,
        delivery: "not_sent",
      });
    }
    throw new RpcProtocolError(cause.code, cause.message, {
      delivery: "unknown",
      release: "unknown",
      ...cause.data,
    });
  } finally {
    clearTimeout(timer);
    active.removeEventListener("abort", cancel);
    appSignal?.removeEventListener("abort", disconnect);
  }
}
