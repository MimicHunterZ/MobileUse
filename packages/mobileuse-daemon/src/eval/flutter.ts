import { existsSync } from "node:fs";
import {
  checkSchema,
  type EvalTarget,
  type EvalValue,
  FLUTTER_EVAL_EXTENSION,
  FlutterEvalExtensionErrorSchema,
  type FlutterEvalExtensionParams,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AdbExecutor } from "../discovery/adb-backend.ts";
import type { TcpForwardHandle } from "../discovery/device.ts";
import { type ConnectedApp, requireForeground } from "../session/registry.ts";
import {
  checkEvalStart,
  checkedEvalValue,
  checkPreSendAbort,
  createEvalSession,
  type EvalControl,
  remainingEvalMs,
  resolvePinnedTarget,
  sessionClosedError,
  throwIfEvalSessionClosed,
} from "./control.ts";
import { formatDartSnippet } from "./dart.ts";
import { parseDartSnippet } from "./dart-parser.ts";
import { resolveBridgeContext } from "./flutter-bridge.ts";
import type { FrontendLease, FrontendServerPool } from "./flutter-frontend.ts";
import {
  extractAndroidKernelBlob,
  type IosAppContainerResolver,
  pruneKernelCache,
  resolveIosKernelBlob,
} from "./flutter-kernel.ts";
import { discoverFlutterSdk } from "./flutter-toolchain.ts";
import {
  formatVmServiceWsUri,
  parseVmServiceUrl,
  probeVmServiceWsUri,
  subscribeServiceRegistrations,
  type VmInstanceRef,
  type VmIsolate,
  VmRpcError,
  VmServiceClient,
} from "./flutter-vm.ts";

export interface FlutterEvalHost {
  cacheDir: string;
  frontendPool: FrontendServerPool;
  openAndroidTcpForward?: (deviceId: string, remotePort: number) => Promise<TcpForwardHandle>;
  runAdb?: AdbExecutor;
  getIosAppContainer?: IosAppContainerResolver;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

function extensionError(details: string): RpcProtocolError {
  let failure: unknown;
  try {
    failure = JSON.parse(details);
  } catch {
    // Invalid extension errors cannot establish whether the snippet ran.
  }
  if (checkSchema(FlutterEvalExtensionErrorSchema, failure)) {
    const { code, message } = failure;
    switch (code) {
      case "EVAL_FAILED":
        return new RpcProtocolError(code, message, { execution: "failed" });
      case "STALE_REF":
      case "INVALID_ARGS":
        return new RpcProtocolError(code, message, { execution: "not_started" });
      case "TIMEOUT":
      case "DISCONNECTED":
        return new RpcProtocolError(code, message, { execution: "unknown" });
    }
  }
  return new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid Flutter eval error", {
    execution: "unknown",
  });
}

export function mapVmEvaluateError(err: unknown, stage: "prepare" | "run"): never {
  if (!(err instanceof VmRpcError)) throw err;
  const details = (err.data as { details?: unknown } | undefined)?.details;
  if (stage === "run" && err.code === -32000) {
    throw extensionError(typeof details === "string" ? details : "");
  }
  if (stage === "prepare" && err.code === 113) {
    throw new RpcProtocolError(
      "COMPILE_ERROR",
      typeof details === "string" ? details : err.rpcMessage,
      {
        execution: "not_started",
      },
    );
  }
  if (err.code === -32601) {
    throw new RpcProtocolError("UNSUPPORTED", err.rpcMessage, { execution: "not_started" });
  }
  if (err.code === 105 || err.code === -32602 || err.code === -32600) {
    throw new RpcProtocolError("INTERNAL", err.rpcMessage, { execution: "not_started" });
  }
  throw new RpcProtocolError(err.code === 112 ? "DISCONNECTED" : "INTERNAL", err.rpcMessage, {
    execution: stage === "prepare" ? "not_started" : "unknown",
  });
}

export interface FlutterEvalRequest {
  readonly code: string;
  readonly library?: string;
}

async function resolveVmWsEndpoint(
  app: ConnectedApp,
  vmServiceUri: string,
  host: FlutterEvalHost,
  signal: AbortSignal,
): Promise<{ wsUri: string; forward?: TcpForwardHandle }> {
  const platform = app.hello.sdk.platform;
  if (platform === "android") {
    if (!host.openAndroidTcpForward) {
      throw new RpcProtocolError(
        "INTERNAL",
        "Android ADB transport is unavailable for Flutter eval",
      );
    }
    const { url: vmUrl, port: devicePort } = parseVmServiceUrl(vmServiceUri);
    const forward = await host.openAndroidTcpForward(app.deviceId, devicePort);
    try {
      const forwardedWsUri = formatVmServiceWsUri(vmUrl, forward.host, forward.port);
      const probed = await probeVmServiceWsUri(forwardedWsUri, signal);
      if (probed.kind === "redirect") {
        await forward.close();
        return { wsUri: probed.wsUri };
      }
      if (probed.kind === "ready") {
        return { wsUri: probed.wsUri, forward };
      }
      // After flutter attach calls _yieldControlToDDS on Android, Dart's Service.getInfo()
      // reports the host-side DDS URI directly, so the device port does not exist.
      const hostWsUri = formatVmServiceWsUri(vmUrl, "127.0.0.1", devicePort);
      const hostProbed = await probeVmServiceWsUri(hostWsUri, signal);
      if (hostProbed.kind === "ready" || hostProbed.kind === "redirect") {
        await forward.close();
        return { wsUri: hostProbed.wsUri };
      }
      return { wsUri: forwardedWsUri, forward };
    } catch (err) {
      await forward.close();
      throw err;
    }
  }
  if (platform === "ios") {
    // Re-check foreground right before touching the simulator VM Service port to avoid hanging a suspended isolate.
    requireForeground(app);
    const { url: vmUrl, port: devicePort } = parseVmServiceUrl(vmServiceUri);
    const wsUri = formatVmServiceWsUri(vmUrl, "127.0.0.1", devicePort);
    const probed = await probeVmServiceWsUri(wsUri, signal);
    if (probed.kind === "unreachable") {
      throw new RpcProtocolError(
        "DISCONNECTED",
        `Failed to connect to Dart VM Service at ${wsUri}`,
        { execution: "not_started" },
      );
    }
    return { wsUri: probed.wsUri };
  }
  throw new RpcProtocolError("UNSUPPORTED", `Unsupported Flutter eval host platform: ${platform}`);
}

// Reinstalling the app creates a new SDK connection, even if the PID is reused.
const iosContainers = new WeakMap<ConnectedApp, string>();

async function acquireExpressionCompiler(
  app: ConnectedApp,
  client: VmServiceClient,
  host: FlutterEvalHost,
  control: EvalControl,
  signal: AbortSignal,
): Promise<FrontendLease> {
  const vm = await client.call<{ version?: string }>("getVM", {}, signal);
  const vmVersion = vm.version ?? "";

  let kernel: Awaited<ReturnType<typeof extractAndroidKernelBlob>>;
  if (app.hello.sdk.platform === "android") {
    if (!host.runAdb) {
      throw new RpcProtocolError(
        "INTERNAL",
        "Android ADB transport is unavailable for Flutter eval",
      );
    }
    kernel = await extractAndroidKernelBlob({
      adb: host.runAdb,
      deviceId: app.deviceId,
      appId: app.appId,
      cacheRoot: host.cacheDir,
      timeoutMs: remainingEvalMs(control),
      signal,
    });
  } else {
    const { getIosAppContainer } = host;
    if (!getIosAppContainer) {
      throw new RpcProtocolError(
        "INTERNAL",
        "iOS simulator backend is unavailable for Flutter eval",
      );
    }
    kernel = await resolveIosKernelBlob({
      getAppContainer: async (deviceId, appId, signal) => {
        const cached = iosContainers.get(app);
        if (cached && existsSync(cached)) return cached;
        const path = await getIosAppContainer(deviceId, appId, signal);
        iosContainers.set(app, path);
        return path;
      },
      deviceId: app.deviceId,
      appId: app.appId,
      cacheRoot: host.cacheDir,
      signal,
    });
  }

  signal.throwIfAborted();
  pruneKernelCache(kernel, (path) => host.frontendPool.retireIdle(path));
  const sdk = discoverFlutterSdk({ vmVersion, kernelFormat: kernel.formatVersion }, host);

  return host.frontendPool.acquire(sdk, kernel);
}

function checkPreparation(result: VmInstanceRef): void {
  if (result.type === "@Error" || result.type === "Error") {
    throw new RpcProtocolError(
      result.kind === "LanguageError" ? "COMPILE_ERROR" : "INTERNAL",
      result.message || "Dart expression preparation failed",
      { execution: "not_started" },
    );
  }
  if (result.kind !== "Bool" || !["true", "false"].includes(result.valueAsString ?? "")) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid Flutter eval registration");
  }
  if (result.valueAsString === "false") {
    throw new RpcProtocolError("STALE_REF", "Flutter eval pin expired or already used");
  }
}

function releaseFlutterPin(app: ConnectedApp, release: () => Promise<void>): Promise<void> | void {
  const { connection } = app;
  if (connection.isClosed) return;
  if (app.hello.sdk.platform !== "ios" || app.foreground) return release();

  // A suspended iOS process cannot acknowledge release. Keep cleanup on the original connection.
  const unsubscribe = connection.onEvent(({ method }) => {
    if (method !== SdkMethod.SESSION_FOREGROUND || !app.foreground) return;
    unsubscribe();
    connection.closedSignal.removeEventListener("abort", unsubscribe);
    void release();
  });
  connection.closedSignal.addEventListener("abort", unsubscribe, { once: true });
}

export async function executeFlutterEval(
  app: ConnectedApp,
  target: EvalTarget,
  request: FlutterEvalRequest,
  control: EvalControl,
  host: FlutterEvalHost | undefined,
): Promise<EvalValue> {
  const { code, library } = request;
  const session = createEvalSession(app, target, control);
  const { bound, sessionSignal } = session;

  const parsedSnippet = parseDartSnippet(code);
  if (!host) {
    throw new RpcProtocolError("INTERNAL", "Flutter eval host is not configured");
  }

  const resolved = await resolvePinnedTarget("flutter", session);

  let forward: TcpForwardHandle | undefined;
  let client: VmServiceClient | undefined;
  let frontend: FrontendLease | undefined;
  let finished = false;
  let value: unknown;

  try {
    checkPreSendAbort(
      app,
      control.signal,
      bound,
      "Session closed before connecting to Dart VM Service",
    );
    if (!control.isCurrentApp()) {
      throw sessionClosedError(bound, "App changed before connecting to Dart VM Service");
    }

    const endpoint = await resolveVmWsEndpoint(app, resolved.vmServiceUri, host, sessionSignal);
    forward = endpoint.forward;

    client = new VmServiceClient(endpoint.wsUri);
    await client.connect(sessionSignal);
    const services = await subscribeServiceRegistrations(client, sessionSignal);

    const isolate = await client.call<VmIsolate>(
      "getIsolate",
      { isolateId: resolved.isolateId },
      sessionSignal,
    );
    const bridgeCtx = await resolveBridgeContext(
      client,
      isolate,
      resolved.pinId,
      target.kind,
      library,
      sessionSignal,
    );

    if (!services.hasService("compileExpression")) {
      const rootLibUri = isolate.rootLib?.uri;
      if (!rootLibUri) {
        throw new RpcProtocolError("INTERNAL", "Target Flutter isolate has no root library");
      }
      const compilerSignal = AbortSignal.any([sessionSignal, client.closedSignal]);
      frontend = await acquireExpressionCompiler(app, client, host, control, compilerSignal);
      const { proc } = frontend;
      await proc.ensureInitialized(rootLibUri, compilerSignal);
      await client.registerCompileExpression(
        (params) => proc.compileExpression(params, compilerSignal),
        compilerSignal,
      );
    }

    const { isolateId, pinId } = resolved;
    remainingEvalMs(control);
    const prepared = await client
      .call<VmInstanceRef>(
        "evaluate",
        {
          isolateId,
          targetId: bridgeCtx.targetLibId,
          expression: formatDartSnippet(parsedSnippet, bridgeCtx.nullBindings),
          scope: bridgeCtx.scope,
          disableBreakpoints: true,
        },
        sessionSignal,
      )
      .catch((err: unknown) => {
        checkPreSendAbort(app, control.signal, bound, "Session closed during Flutter compilation");
        mapVmEvaluateError(err, "prepare");
      });
    checkPreparation(prepared);
    const remaining = checkEvalStart(session);
    const params: FlutterEvalExtensionParams = { pinId, timeoutMs: String(remaining) };
    try {
      value = await client.call(
        FLUTTER_EVAL_EXTENSION,
        { isolateId, ...params },
        sessionSignal,
        control.onSent,
      );
      finished = true;
    } catch (err) {
      throwIfEvalSessionClosed(app, control.signal, "Session closed during Flutter evaluation");
      finished = err instanceof VmRpcError && err.code === -32000;
      mapVmEvaluateError(err, "run");
    }
  } finally {
    if (!finished) await releaseFlutterPin(app, resolved.release);
    await client?.close();
    frontend?.release();
    await forward?.close();
  }
  throwIfEvalSessionClosed(app, control.signal, "Session closed while reading Flutter eval result");
  if (!control.isCurrentApp()) {
    throw new RpcProtocolError("DISCONNECTED", "App changed while reading Flutter eval result");
  }
  remainingEvalMs(control);
  return checkedEvalValue(value);
}
