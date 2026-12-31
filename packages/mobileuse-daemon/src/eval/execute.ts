import {
  type EvalErrorData,
  type EvalParams,
  type EvalResult,
  matchesEvalError,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { LockManager } from "../lock-manager.ts";
import type { AppLink } from "../session/app-link.ts";
import { type Registry, requireForeground } from "../session/registry.ts";
import {
  bindEvaluation,
  type EvalSnapshots,
  type ExecuteEvalOptions,
  recordEvalHandles,
} from "./binding.ts";

export async function executeEval(
  locks: Pick<LockManager, "enqueueLocked">,
  registry: Pick<Registry, "resolveApp"> & { readonly snapshots: EvalSnapshots },
  link: Pick<AppLink, "scanApps" | "suspendHeartbeat">,
  params: EvalParams,
  timeoutMs: number,
  signal: AbortSignal,
  options?: ExecuteEvalOptions,
): Promise<EvalResult> {
  const deadline = Math.min(params.deadlineMs, Date.now() + timeoutMs);
  const timeout = new RpcProtocolError("TIMEOUT", "Eval deadline exceeded");
  const expires = new AbortController();
  const timer = setTimeout(() => expires.abort(timeout), deadline - Date.now());
  const queued = AbortSignal.any([signal, expires.signal]);
  const cancelled = Promise.withResolvers<never>();
  const cancelQueued = () => cancelled.reject(queued.reason);
  let active = queued;
  let sent = false;

  try {
    if (deadline <= Date.now()) throw timeout;
    queued.addEventListener("abort", cancelQueued, { once: true });
    const job = locks.enqueueLocked(params, queued, async (deviceId, unlocked) => {
      queued.removeEventListener("abort", cancelQueued);
      active = AbortSignal.any([queued, unlocked]);
      const mismatches = await link.scanApps(deviceId, active);
      active.throwIfAborted();

      const app = registry.resolveApp(deviceId, params.app, mismatches);
      const { runtime, thread, execute } = bindEvaluation(
        registry.snapshots,
        app,
        params,
        () => link.suspendHeartbeat(app),
        options,
      );
      if (app.hello.sdk.platform === "ios") requireForeground(app);
      const response = await execute({
        deadline,
        signal: active,
        timeoutError: timeout,
        isCurrentApp() {
          try {
            return registry.resolveApp(deviceId, params.app) === app;
          } catch {
            return false;
          }
        },
        onSent() {
          sent = true;
        },
      });
      recordEvalHandles(app.connection, runtime, response.handles);
      const { target } = params;
      return { ...(target && { target }), thread, value: response.value };
    });
    return await Promise.race([job, cancelled.promise]);
  } catch (error) {
    if (sent && error instanceof RpcRemoteError) {
      if (matchesEvalError(error.code, error.data)) throw error;
      if (error.data !== undefined || !matchesEvalError(error.code, { execution: "unknown" }))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval error receipt", {
          execution: "unknown",
        });
    }
    if (error instanceof RpcProtocolError && error !== active.reason) {
      if (!(error instanceof RpcRemoteError) && matchesEvalError(error.code, error.data)) {
        throw error;
      }
      if (!sent) {
        throw new RpcProtocolError(error.code, error.message, { execution: "not_started" });
      }
    }
    const cause = active.aborted ? active.reason : error;
    const data = { execution: sent ? "unknown" : "not_started" } satisfies EvalErrorData;
    if (cause instanceof RpcProtocolError)
      throw new RpcProtocolError(cause.code, cause.message, data);
    throw new RpcProtocolError("INTERNAL", String(cause), data);
  } finally {
    queued.removeEventListener("abort", cancelQueued);
    clearTimeout(timer);
  }
}
