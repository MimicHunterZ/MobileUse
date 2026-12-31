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
  homeDir?: string;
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

const NATIVE_SOURCE_PLATFORMS = new Map<string, { platform: EvalPlatform; language: string }>([
  [".kt", { platform: "android", language: "Kotlin" }],
  [".swift", { platform: "ios", language: "Swift" }],
]);

const runtimeMethods = SdkModule.RUNTIME;
const requiredMethods = {
  android: [runtimeMethods.EVAL],
  ios: [runtimeMethods.RESOLVE, runtimeMethods.EXECUTE, runtimeMethods.RELEASE],
  flutter: [runtimeMethods.FLUTTER_RESOLVE, runtimeMethods.FLUTTER_RELEASE],
} satisfies Record<EvalPlatform | "flutter", string[]>;

function hasRuntimeMethods(app: ConnectedApp, methods: readonly string[]): boolean {
  return app.hello.modules.some(
    (m) => m.name === runtimeMethods.NAME && methods.every((method) => m.methods.includes(method)),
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

function bindEvaluation(
  registry: Registry,
  app: ConnectedApp,
  params: EvalParams,
  link: AppLink,
  options: ExecuteEvalOptions | undefined,
): {
  runtime: EvalRuntime;
  thread: EvalThread;
  execute: (control: EvalControl) => Promise<EvalValue>;
} {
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

  const flutterSupported = hasRuntimeMethods(app, requiredMethods.flutter);
  const runtime = selected ?? (flutterSupported ? "flutter" : "native");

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
    return {
      runtime,
      thread: "main",
      execute: (control) => executeFlutterEval(app, evalTarget, params, control, options?.flutter),
    };
  }

  if (params.library !== undefined) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "--library is only supported for Flutter (Dart) eval",
    );
  }

  if (!hasRuntimeMethods(app, requiredMethods[platform])) {
    const name = platform === "ios" ? "iOS" : "Android";
    throw new RpcProtocolError("UNSUPPORTED", `${name} Debug SDK with eval support required`);
  }
  const thread = params.thread ?? (params.target ? "main" : "worker");
  const source = { code: params.code, thread };
  return {
    runtime,
    thread,
    execute(control) {
      if (platform === "android") {
        return executeAndroidEval(
          app,
          evalTarget,
          { ...source, ...(params.file !== undefined && { file: params.file }) },
          control,
          options?.homeDir,
        );
      }
      return executeIosEval(app, evalTarget, source, control, {
        suspendHeartbeat: () => link.suspendHeartbeat(app),
        ...(options?.lldbDapPath !== undefined && { lldbDapPath: options.lldbDapPath }),
      });
    },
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
      const { runtime, thread, execute } = bindEvaluation(registry, app, params, link, options);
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
