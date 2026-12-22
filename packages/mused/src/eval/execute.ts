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
  root: EvalValue["value"],
): void {
  let table = sessionHandleRuntimes.get(connection);
  const stack: EvalValue["value"][] = [root];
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

type EvalPlatform = ConnectedApp["hello"]["sdk"]["platform"];
type EvalBackendKey = `${EvalRuntime}:${EvalPlatform}`;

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
  requireForeground: boolean;
  execute: (ctx: EvalBackendContext) => Promise<EvalValue>;
}

const FLUTTER_RUNTIME_METHODS = [
  SdkModule.RUNTIME.FLUTTER_RESOLVE,
  SdkModule.RUNTIME.FLUTTER_RELEASE,
] as const;

const NATIVE_SOURCE_PLATFORMS = new Map<string, { platform: EvalPlatform; language: string }>([
  [".kt", { platform: "android", language: "Kotlin" }],
  [".swift", { platform: "ios", language: "Swift" }],
]);

const runFlutterBackend = (ctx: EvalBackendContext): Promise<EvalValue> =>
  executeFlutterEval(
    ctx.app,
    ctx.evalTarget,
    { code: ctx.params.code, library: ctx.params.library },
    ctx.control,
    ctx.options?.flutter,
  );

const EVAL_BACKENDS: Record<EvalBackendKey, EvalBackend> = {
  "flutter:android": {
    requiredMethods: FLUTTER_RUNTIME_METHODS,
    unsupportedMessage: "Flutter Debug SDK (mobileuse_flutter) with eval support required",
    requireForeground: false,
    execute: runFlutterBackend,
  },
  "flutter:ios": {
    requiredMethods: FLUTTER_RUNTIME_METHODS,
    unsupportedMessage: "Flutter Debug SDK (mobileuse_flutter) with eval support required",
    requireForeground: true,
    execute: runFlutterBackend,
  },
  "native:ios": {
    requiredMethods: [SdkModule.RUNTIME.RESOLVE, SdkModule.RUNTIME.RELEASE],
    unsupportedMessage: "iOS Debug SDK with eval support required",
    requireForeground: true,
    execute: (ctx) =>
      executeIosEval(
        ctx.app,
        ctx.evalTarget,
        { code: ctx.params.code, thread: ctx.thread },
        ctx.control,
        {
          suspendHeartbeat: () => ctx.link.suspendHeartbeat(ctx.app),
          lldbDapPath: ctx.options?.lldbDapPath,
        },
      ),
  },
  "native:android": {
    requiredMethods: [SdkModule.RUNTIME.EVAL],
    unsupportedMessage: "Android Debug SDK with eval support required",
    requireForeground: false,
    execute: (ctx) =>
      executeAndroidEval(
        ctx.app,
        ctx.evalTarget,
        { code: ctx.params.code, thread: ctx.thread },
        ctx.control,
      ),
  },
};

function hasRuntimeMethods(app: ConnectedApp, ...methods: string[]): boolean {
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

  const flutterSupported = hasRuntimeMethods(app, ...FLUTTER_RUNTIME_METHODS);
  const runtime: EvalRuntime =
    params.runtime ?? targetRuntime ?? fromFile ?? (flutterSupported ? "flutter" : "native");

  if (runtime === "flutter") {
    if (!flutterSupported) {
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

      const { evalTarget, runtime, thread } = resolveRuntimeAndThread(registry, app, params);
      const backend = EVAL_BACKENDS[`${runtime}:${app.hello.sdk.platform}`];
      if (!hasRuntimeMethods(app, ...backend.requiredMethods)) {
        throw new RpcProtocolError("UNSUPPORTED", backend.unsupportedMessage);
      }
      if (backend.requireForeground) {
        requireForeground(app);
      }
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
