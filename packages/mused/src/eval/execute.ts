import {
  type AndroidEvalParams,
  type EvalErrorData,
  type EvalParams,
  type EvalResult,
  isEvalValue,
  matchesEvalError,
  SdkMethod,
  SdkModule,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { LockManager } from "../lock-manager.ts";
import type { AppLink } from "../session/app-link.ts";
import type { Registry } from "../session/registry.ts";
import { executeIosEval } from "./ios.ts";
import { compileKotlin } from "./kotlin.ts";

export async function executeEval(
  locks: LockManager,
  registry: Registry,
  link: AppLink,
  params: EvalParams,
  timeoutMs: number,
  signal: AbortSignal,
): Promise<EvalResult> {
  const deadline = Math.min(params.deadlineMs, Date.now() + timeoutMs);
  const timeout = new RpcProtocolError("TIMEOUT", "Eval deadline exceeded");
  const expires = new AbortController();
  const timer = setTimeout(() => expires.abort(timeout), deadline - Date.now());
  let active = AbortSignal.any([signal, expires.signal]);
  let sent = false;
  try {
    if (deadline <= Date.now()) throw timeout;
    const cancelled = new Promise<never>((_, reject) => {
      expires.signal.addEventListener("abort", () => reject(timeout), { once: true });
    });
    const job = locks.enqueueLocked(params, active, async (deviceId, unlocked) => {
      active = AbortSignal.any([active, unlocked]);
      await link.scanApps(deviceId, active);
      active.throwIfAborted();
      const app = registry.resolveApp(deviceId, params.app);
      const { target, thread } = params;
      if (app.hello.sdk.platform === "ios") {
        const hasIosRuntime = app.hello.modules.some(
          (m) =>
            m.name === SdkModule.RUNTIME.NAME &&
            m.methods.includes(SdkModule.RUNTIME.RESOLVE) &&
            m.methods.includes(SdkModule.RUNTIME.RELEASE),
        );
        if (!hasIosRuntime) {
          throw new RpcProtocolError("UNSUPPORTED", "iOS Debug SDK with eval support required");
        }
        const response = await executeIosEval({
          deviceId,
          app,
          registry,
          link,
          params,
          deadline,
          active,
          timeoutError: timeout,
          onSent: () => {
            sent = true;
          },
        });
        return { ...(target && { target }), thread, value: response.value };
      }
      if (
        app.hello.sdk.platform !== "android" ||
        !app.hello.modules.some(
          (m) => m.name === SdkModule.RUNTIME.NAME && m.methods.includes(SdkModule.RUNTIME.EVAL),
        )
      )
        throw new RpcProtocolError("UNSUPPORTED", "Android Debug SDK with eval support required");
      const compiling = AbortSignal.any([active, app.connection.closedSignal]);
      const node = target?.startsWith("@")
        ? registry.snapshotStore(app).locateTarget(app.connection, Number(target.slice(1)))
        : undefined;
      const dex = await compileKotlin(params.code, compiling).finally(() => {
        active.throwIfAborted();
        if (target && app.connection.isClosed)
          throw new RpcProtocolError("STALE_REF", "Session changed during compilation");
      });
      active = compiling;
      active.throwIfAborted();
      if (registry.resolveApp(deviceId, params.app) !== app)
        throw new RpcProtocolError(
          target ? "STALE_REF" : "DISCONNECTED",
          "App changed during compilation",
        );
      const request: AndroidEvalParams = {
        dex,
        thread,
        target: node
          ? { kind: "node", localId: node.localId }
          : target
            ? { kind: "object", handle: target }
            : { kind: "unbound" },
      };
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw timeout;
      const response = await app.connection.request(SdkMethod.RUNTIME_EVAL, request, {
        timeoutMs: remaining,
        signal: active,
        onSent: () => {
          sent = true;
        },
      });
      if (!isEvalValue(response))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval result");
      return { ...(target && { target }), thread, value: response.value };
    });
    return await Promise.race([job, cancelled]);
  } catch (error) {
    if (sent && error instanceof RpcRemoteError) {
      if (matchesEvalError(error.code, error.data)) throw error;
      if (error.data !== undefined || !matchesEvalError(error.code, { execution: "unknown" }))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval error receipt", {
          execution: "unknown",
        });
    }
    if (
      !active.aborted &&
      error instanceof RpcProtocolError &&
      !(error instanceof RpcRemoteError) &&
      matchesEvalError(error.code, error.data)
    ) {
      throw error;
    }
    const cause = active.aborted ? active.reason : error;
    const data = { execution: sent ? "unknown" : "not_started" } satisfies EvalErrorData;
    if (cause instanceof RpcProtocolError)
      throw new RpcProtocolError(cause.code, cause.message, data);
    throw new RpcProtocolError("INTERNAL", String(cause), data);
  } finally {
    clearTimeout(timer);
  }
}
