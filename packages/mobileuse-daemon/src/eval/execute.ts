import { extname } from "node:path";
import {
  type EvalErrorData,
  type EvalParams,
  type EvalResult,
  type EvalRuntime,
  type EvalTarget,
  type EvalThread,
  type EvalValue,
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

function recordEvalHandles(
  connection: RpcConnection,
  runtime: EvalRuntime,
  handles: EvalValue["handles"],
): void {
  if (handles.length === 0) return;
  let table = sessionHandleRuntimes.get(connection);
  if (!table) {
    table = new Map();
    sessionHandleRuntimes.set(connection, table);
  }
  for (const handle of handles) table.set(handle, runtime);
}

function buildEvalTarget(
  registry: Registry,
  app: ConnectedApp,
  target: string | undefined,
): { evalTarget: EvalTarget; targetRuntime: EvalRuntime | undefined } {
  if (!target) return { evalTarget: { kind: "unbound" }, targetRuntime: undefined };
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

type EvalPlatform = ConnectedApp["hello"]["sdk"]["platform"];

interface EvalBackendContext {
  app: ConnectedApp;
  evalTarget: EvalTarget;
  params: EvalParams;
  thread: EvalThread;
  control: EvalControl;
  link: AppLink;
  options: ExecuteEvalOptions | undefined;
}

interface EvalBackend {
  requiredMethods: readonly string[];
  unsupportedMessage: string;
  execute: (ctx: EvalBackendContext) => Promise<EvalValue>;
}

const NATIVE_SOURCE_PLATFORMS = new Map<string, { platform: EvalPlatform; language: string }>([
  [".kt", { platform: "android", language: "Kotlin" }],
  [".swift", { platform: "ios", language: "Swift" }],
]);

const FLUTTER_BACKEND: EvalBackend = {
  requiredMethods: [SdkModule.RUNTIME.FLUTTER_RESOLVE, SdkModule.RUNTIME.FLUTTER_RELEASE],
  unsupportedMessage: "Flutter Debug SDK (mobileuse_flutter) with eval support required",
  execute: (ctx) =>
    executeFlutterEval(ctx.app, ctx.evalTarget, ctx.params, ctx.control, ctx.options?.flutter),
};

const NATIVE_BACKENDS: Record<EvalPlatform, EvalBackend> = {
  ios: {
    requiredMethods: [
      SdkModule.RUNTIME.RESOLVE,
      SdkModule.RUNTIME.EXECUTE,
      SdkModule.RUNTIME.RELEASE,
    ],
    unsupportedMessage: "iOS Debug SDK with eval support required",
    execute: (ctx) =>
      executeIosEval(
        ctx.app,
        ctx.evalTarget,
        { code: ctx.params.code, thread: ctx.thread },
        ctx.control,
        {
          suspendHeartbeat: () => ctx.link.suspendHeartbeat(ctx.app),
          ...(ctx.options?.lldbDapPath !== undefined && { lldbDapPath: ctx.options.lldbDapPath }),
        },
      ),
  },
  android: {
    requiredMethods: [SdkModule.RUNTIME.EVAL],
    unsupportedMessage: "Android Debug SDK with eval support required",
    execute: (ctx) =>
      executeAndroidEval(
        ctx.app,
        ctx.evalTarget,
        { code: ctx.params.code, thread: ctx.thread },
        ctx.control,
      ),
  },
};

function hasRuntimeMethods(app: ConnectedApp, methods: readonly string[]): boolean {
  return app.hello.modules.some(
    (m) =>
      m.name === SdkModule.RUNTIME.NAME && methods.every((method) => m.methods.includes(method)),
  );
}

function inferRuntimeFromFile(
  file: string | undefined,
  platform: EvalPlatform,
): EvalRuntime | undefined {
  if (!file) return undefined;
  const ext = extname(file).toLowerCase();
  if (ext === ".dart") return "flutter";
  const native = NATIVE_SOURCE_PLATFORMS.get(ext);
  if (!native) return undefined;
  if (platform !== native.platform) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `${native.language} source file (${file}) cannot run on ${platform} host`,
    );
  }
  return "native";
}

function resolveRuntimeAndThread(
  registry: Registry,
  app: ConnectedApp,
  params: EvalParams,
): { evalTarget: EvalTarget; runtime: EvalRuntime; thread: EvalThread; backend: EvalBackend } {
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

  const selected = params.runtime ?? targetRuntime ?? fromFile;
  if (!selected && evalTarget.kind === "object") {
    throw new RpcProtocolError(
      "STALE_REF",
      `${evalTarget.handle} does not belong to this SDK session`,
    );
  }

  const flutterSupported = hasRuntimeMethods(app, FLUTTER_BACKEND.requiredMethods);
  const runtime = selected ?? (flutterSupported ? "flutter" : "native");

  if (runtime === "flutter") {
    if (!flutterSupported) {
      throw new RpcProtocolError("UNSUPPORTED", FLUTTER_BACKEND.unsupportedMessage);
    }
    if (params.thread === "worker") {
      throw new RpcProtocolError(
        "UNSUPPORTED",
        "Flutter eval runs on the target UI Isolate and does not support --thread worker",
      );
    }
    return { evalTarget, runtime, thread: "main", backend: FLUTTER_BACKEND };
  }

  if (params.library !== undefined) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "--library is only supported for Flutter (Dart) eval",
    );
  }

  const backend = NATIVE_BACKENDS[platform];
  if (!hasRuntimeMethods(app, backend.requiredMethods)) {
    throw new RpcProtocolError("UNSUPPORTED", backend.unsupportedMessage);
  }
  return {
    evalTarget,
    runtime,
    backend,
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

    const job = locks.enqueueLocked(params, active, async (deviceId, unlocked, logs) => {
      started = true;
      cancelQueued?.();
      active = AbortSignal.any([active, unlocked]);
      const mismatches = await link.scanApps(deviceId, active);
      active.throwIfAborted();

      const app = registry.resolveApp(deviceId, params.app, mismatches);
      logs?.select(app);
      const { target } = params;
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

      const { evalTarget, runtime, thread, backend } = resolveRuntimeAndThread(
        registry,
        app,
        params,
      );
      if (app.hello.sdk.platform === "ios") requireForeground(app);
      const control: EvalControl = {
        deadline,
        signal: active,
        timeoutError: timeout,
        isCurrentApp,
        onSent,
      };
      const response = await backend.execute({
        app,
        evalTarget,
        params,
        thread,
        control,
        link,
        options,
      });
      recordEvalHandles(app.connection, runtime, response.handles);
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
