import { extname } from "node:path";
import {
  checkSchema,
  type EvalErrorData,
  EvalHandleSchema,
  type EvalParams,
  type EvalResult,
  type EvalRuntime,
  type EvalTarget,
  type EvalThread,
  type EvalValue,
  type JsonValue,
  matchesEvalError,
  SdkModule,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { LockManager } from "../lock-manager.ts";
import type { AppLink } from "../session/app-link.ts";
import { type ConnectedApp, type Registry, requireForeground } from "../session/registry.ts";
import { executeAndroidEval } from "./android.ts";
import type { EvalControl } from "./control.ts";
import { executeFlutterEval, type FlutterEvalHost } from "./flutter.ts";
import { executeIosEval } from "./ios.ts";

export interface ExecuteEvalOptions {
  lldbDapPath?: string;
  flutter?: FlutterEvalHost;
}

const sessionHandleRuntimes = new WeakMap<RpcConnection, Map<string, EvalRuntime>>();

function recordEvalHandles(connection: RpcConnection, runtime: EvalRuntime, root: JsonValue): void {
  let table = sessionHandleRuntimes.get(connection);
  const stack: JsonValue[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object") continue;
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item);
      continue;
    }
    if (checkSchema<{ handle: string; type: string }>(EvalHandleSchema, current)) {
      if (!table) {
        table = new Map<string, EvalRuntime>();
        sessionHandleRuntimes.set(connection, table);
      }
      table.set(current.handle, runtime);
      continue;
    }
    for (const value of Object.values(current)) {
      if (value !== undefined) stack.push(value);
    }
  }
}

function buildEvalTarget(
  registry: Registry,
  app: ConnectedApp,
  target: string | undefined,
): { evalTarget: EvalTarget; targetRuntime?: EvalRuntime } {
  if (!target) return { evalTarget: { kind: "unbound" } };
  if (target.startsWith("@")) {
    const node = registry.snapshotStore(app).locateTarget(app.connection, Number(target.slice(1)));
    return {
      evalTarget: { kind: "node", localId: node.localId },
      targetRuntime: node.isFlutter ? "flutter" : "native",
    };
  }
  return {
    evalTarget: { kind: "object", handle: target },
    targetRuntime: sessionHandleRuntimes.get(app.connection)?.get(target),
  };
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

function hasFlutterRuntime(app: ConnectedApp): boolean {
  return app.hello.modules.some(
    (m) =>
      m.name === SdkModule.RUNTIME.NAME &&
      m.methods.includes(SdkModule.RUNTIME.FLUTTER_RESOLVE) &&
      m.methods.includes(SdkModule.RUNTIME.FLUTTER_RELEASE),
  );
}

function inferRuntimeFromFile(
  file: string | undefined,
  platform: "android" | "ios",
): EvalRuntime | undefined {
  if (!file) return undefined;
  const ext = extname(file).toLowerCase();
  if (ext === ".dart") return "flutter";
  if (ext === ".kt") {
    if (platform !== "android") {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `Kotlin source file (${file}) cannot run on ${platform} host`,
      );
    }
    return "native";
  }
  if (ext === ".swift") {
    if (platform !== "ios") {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        `Swift source file (${file}) cannot run on ${platform} host`,
      );
    }
    return "native";
  }
  return undefined;
}

function resolveRuntimeAndThread(
  registry: Registry,
  app: ConnectedApp,
  params: EvalParams,
): { evalTarget: EvalTarget; runtime: EvalRuntime; thread: EvalThread } {
  const platform = app.hello.sdk.platform;
  const fromFile = inferRuntimeFromFile(params.file, platform);
  if (params.runtime && fromFile && params.runtime !== fromFile) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Conflicting eval options: --runtime ${params.runtime} conflicts with source file ${params.file}`,
    );
  }

  const { evalTarget, targetRuntime } = buildEvalTarget(registry, app, params.target);
  if (params.runtime && targetRuntime && params.runtime !== targetRuntime) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Conflicting eval options: --runtime ${params.runtime} conflicts with ${targetRuntime} target ${params.target}`,
    );
  }
  if (targetRuntime && fromFile && targetRuntime !== fromFile) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Conflicting eval options: ${targetRuntime} target ${params.target} conflicts with source file ${params.file}`,
    );
  }

  const runtime: EvalRuntime =
    params.runtime ?? targetRuntime ?? fromFile ?? (hasFlutterRuntime(app) ? "flutter" : "native");

  if (runtime === "flutter") {
    if (!hasFlutterRuntime(app)) {
      throw new RpcProtocolError(
        "UNSUPPORTED",
        "Flutter Debug SDK (mobileuse_flutter) with eval support required",
      );
    }
    if (params.thread === "worker") {
      throw new RpcProtocolError(
        "UNSUPPORTED",
        "Flutter eval runs on the target UI Isolate and does not support --thread worker",
      );
    }
    return { evalTarget, runtime, thread: "main" };
  }

  if (params.library !== undefined) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "--library is only supported for Flutter (Dart) eval",
    );
  }

  return {
    evalTarget,
    runtime,
    thread: params.thread ?? (params.target ? "main" : "worker"),
  };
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
      const { target, code } = params;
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

      const { evalTarget, runtime, thread } = resolveRuntimeAndThread(registry, app, params);
      const platform = app.hello.sdk.platform;
      const snippet = { code, thread };
      const control: EvalControl = {
        deadline,
        signal: active,
        timeoutError: timeout,
        isCurrentApp,
        onSent,
      };
      let runPlatformEval: (targetToEval: EvalTarget) => Promise<EvalValue>;
      if (runtime === "flutter") {
        if (platform === "ios") {
          requireForeground(app);
        }
        runPlatformEval = (targetToEval) =>
          executeFlutterEval(
            app,
            targetToEval,
            { code, library: params.library },
            control,
            options?.flutter,
          );
      } else if (platform === "ios") {
        if (!hasIosRuntime(app)) {
          throw new RpcProtocolError("UNSUPPORTED", "iOS Debug SDK with eval support required");
        }
        requireForeground(app);
        runPlatformEval = (targetToEval) =>
          executeIosEval(app, targetToEval, snippet, control, {
            suspendHeartbeat: () => link.suspendHeartbeat(app),
            lldbDapPath: options?.lldbDapPath,
          });
      } else if (platform === "android" && hasAndroidRuntime(app)) {
        runPlatformEval = (targetToEval) => executeAndroidEval(app, targetToEval, snippet, control);
      } else {
        throw new RpcProtocolError("UNSUPPORTED", "Android Debug SDK with eval support required");
      }

      const response = await runPlatformEval(evalTarget);
      recordEvalHandles(app.connection, runtime, response.value);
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
    cancelQueued?.();
    clearTimeout(timer);
  }
}
