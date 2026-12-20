import {
  type EvalErrorData,
  type EvalParams,
  type EvalResult,
  type EvalTarget,
  type EvalValue,
  matchesEvalError,
  SdkModule,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { LockManager } from "../lock-manager.ts";
import type { AppLink } from "../session/app-link.ts";
import { type ConnectedApp, type Registry, requireForeground } from "../session/registry.ts";
import { executeAndroidEval } from "./android.ts";
import { executeIosEval } from "./ios.ts";

export interface EvalControl {
  deadline: number;
  signal: AbortSignal;
  timeoutError: RpcProtocolError;
  isCurrentApp: () => boolean;
  onSent: () => void;
}

export interface ExecuteEvalOptions {
  lldbDapPath?: string;
}

export function sessionClosedError(bound: boolean, message: string): RpcProtocolError {
  return new RpcProtocolError(bound ? "STALE_REF" : "DISCONNECTED", message);
}

function buildEvalTarget(
  registry: Registry,
  app: ConnectedApp,
  target: string | undefined,
): EvalTarget {
  if (!target) return { kind: "unbound" };
  if (target.startsWith("@")) {
    const node = registry.snapshotStore(app).locateTarget(app.connection, Number(target.slice(1)));
    return { kind: "node", localId: node.localId };
  }
  return { kind: "object", handle: target };
}

function hasIosRuntime(app: ConnectedApp): boolean {
  return app.hello.modules.some(
    (m) =>
      m.name === SdkModule.RUNTIME.NAME &&
      m.methods.includes(SdkModule.RUNTIME.RESOLVE) &&
      m.methods.includes(SdkModule.RUNTIME.RELEASE),
  );
}

function hasAndroidRuntime(app: ConnectedApp): boolean {
  return app.hello.modules.some(
    (m) => m.name === SdkModule.RUNTIME.NAME && m.methods.includes(SdkModule.RUNTIME.EVAL),
  );
}

export async function executeEval(
  locks: LockManager,
  registry: Registry,
  link: AppLink,
  params: EvalParams,
  timeoutMs: number,
  signal: AbortSignal,
  options?: ExecuteEvalOptions,
): Promise<EvalResult> {
  const deadline = Math.min(params.deadlineMs, Date.now() + timeoutMs);
  const timeout = new RpcProtocolError("TIMEOUT", "Eval deadline exceeded");
  const expires = new AbortController();
  const timer = setTimeout(() => expires.abort(timeout), deadline - Date.now());
  let active = AbortSignal.any([signal, expires.signal]);
  let sent = false;
  let started = false;
  let cancelQueued: (() => void) | undefined;

  try {
    if (deadline <= Date.now()) throw timeout;
    const queuedAbort = new Promise<never>((_, reject) => {
      const onAbort = () => {
        if (!started) reject(active.reason);
      };
      active.addEventListener("abort", onAbort, { once: true });
      cancelQueued = () => active.removeEventListener("abort", onAbort);
    });

    const job = locks.enqueueLocked(params, active, async (deviceId, unlocked) => {
      started = true;
      cancelQueued?.();
      active = AbortSignal.any([active, unlocked]);
      await link.scanApps(deviceId, active);
      active.throwIfAborted();

      const app = registry.resolveApp(deviceId, params.app);
      const { target, thread, code } = params;
      const isCurrentApp = () => {
        try {
          return registry.resolveApp(deviceId, params.app) === app;
        } catch {
          return false;
        }
      };
      const onSent = () => {
        sent = true;
      };

      const platform = app.hello.sdk.platform;
      const snippet = { code, thread };
      const control: EvalControl = {
        deadline,
        signal: active,
        timeoutError: timeout,
        isCurrentApp,
        onSent,
      };
      let runPlatformEval: (evalTarget: EvalTarget) => Promise<EvalValue>;
      if (platform === "ios") {
        if (!hasIosRuntime(app)) {
          throw new RpcProtocolError("UNSUPPORTED", "iOS Debug SDK with eval support required");
        }
        requireForeground(app);
        runPlatformEval = (evalTarget) =>
          executeIosEval(app, evalTarget, snippet, control, {
            suspendHeartbeat: () => link.suspendHeartbeat(app),
            lldbDapPath: options?.lldbDapPath,
          });
      } else if (platform === "android" && hasAndroidRuntime(app)) {
        runPlatformEval = (evalTarget) => executeAndroidEval(app, evalTarget, snippet, control);
      } else {
        throw new RpcProtocolError("UNSUPPORTED", "Android Debug SDK with eval support required");
      }

      const response = await runPlatformEval(buildEvalTarget(registry, app, target));
      return { ...(target && { target }), thread, value: response.value };
    });
    job.catch(() => {});

    return await Promise.race([job, queuedAbort]);
  } catch (error) {
    if (sent && error instanceof RpcRemoteError) {
      if (matchesEvalError(error.code, error.data)) throw error;
      if (error.data !== undefined || !matchesEvalError(error.code, { execution: "unknown" }))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval error receipt", {
          execution: "unknown",
        });
    }
    if (
      error instanceof RpcProtocolError &&
      !(error instanceof RpcRemoteError) &&
      error !== active.reason &&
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
    cancelQueued?.();
    clearTimeout(timer);
  }
}
