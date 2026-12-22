import {
  type EvalTarget,
  type EvalValue,
  type FlutterEvalResolveResult,
  type FlutterEvalResolveRpcParams,
  isFlutterEvalResolveResult,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { TcpForwardHandle } from "../discovery/adb-forwards.ts";
import { type ConnectedApp, requireForeground } from "../session/registry.ts";
import {
  checkPreSendAbort,
  type EvalControl,
  parseEvalValueJson,
  releasePinnedTarget,
  resolvePinnedTarget,
  sessionClosedError,
  throwIfEvalSessionClosed,
} from "./control.ts";
import { formatDartSnippet, parseDartSnippet } from "./dart.ts";
import { resolveBridgeContext } from "./flutter-bridge.ts";
import type { FrontendLease, FrontendServerPool } from "./flutter-frontend.ts";
import {
  type AdbExecutor,
  extractAndroidKernelBlob,
  type IosAppContainerResolver,
  pruneKernelCache,
  resolveIosKernelBlob,
} from "./flutter-kernel.ts";
import { discoverFlutterSdk, parseVmDartVersion } from "./flutter-toolchain.ts";
import {
  formatVmServiceWsUri,
  parseVmServiceUrl,
  probeVmServiceWsUri,
  readFullVmString,
  subscribeServiceRegistrations,
  type VmInstanceRef,
  type VmIsolate,
  VmRpcError,
  VmServiceClient,
} from "./flutter-vm.ts";

const MIN_PIN_TTL_MS = 15_000;
const PIN_TTL_GRACE_MS = 5_000;
const MAX_INT32 = 0x7fffffff;

export interface FlutterEvalHost {
  cacheDir: string;
  frontendPool: FrontendServerPool;
  openAndroidTcpForward?: (deviceId: string, remotePort: number) => Promise<TcpForwardHandle>;
  runAdb?: AdbExecutor;
  getIosAppContainer?: IosAppContainerResolver;
  env?: NodeJS.ProcessEnv;
  homeDir?: string;
}

export function mapVmEvaluateError(err: unknown): never {
  if (err instanceof RpcProtocolError) throw err;
  if (err instanceof VmRpcError) {
    if (err.code === 113) {
      const details =
        typeof (err.data as { details?: unknown } | undefined)?.details === "string"
          ? (err.data as { details: string }).details
          : err.rpcMessage;
      throw new RpcProtocolError("COMPILE_ERROR", details, { execution: "not_started" });
    }
    if (err.code === 112) {
      throw new RpcProtocolError(
        "DISCONNECTED",
        err.rpcMessage || "Dart VM Service disappeared during evaluation",
        { execution: "unknown" },
      );
    }
    if (err.code === -32601) {
      throw new RpcProtocolError("UNSUPPORTED", err.rpcMessage, { execution: "not_started" });
    }
    if (err.code === 105 || err.code === -32602 || err.code === -32600) {
      throw new RpcProtocolError("INTERNAL", err.rpcMessage, { execution: "not_started" });
    }
    throw new RpcProtocolError("INTERNAL", err.rpcMessage, { execution: "unknown" });
  }
  throw err;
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

async function acquireExpressionCompiler(
  app: ConnectedApp,
  client: VmServiceClient,
  host: FlutterEvalHost,
  deadline: number,
  signal: AbortSignal,
): Promise<FrontendLease> {
  const vm = await client.call<{ version?: string }>("getVM", {}, signal);
  const vmVersion = vm.version ?? "";
  const dartVer = parseVmDartVersion(vmVersion);
  const fallbackMajorMinor = dartVer ? dartVer.split(".").slice(0, 2).join(".") : "3.0";

  const remainingForKernel = Math.max(1000, deadline - Date.now());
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
      fallbackMajorMinor,
      timeoutMs: remainingForKernel,
      signal,
    });
  } else {
    if (!host.getIosAppContainer) {
      throw new RpcProtocolError(
        "INTERNAL",
        "iOS simulator backend is unavailable for Flutter eval",
      );
    }
    kernel = await resolveIosKernelBlob({
      getAppContainer: host.getIosAppContainer,
      deviceId: app.deviceId,
      appId: app.appId,
      cacheRoot: host.cacheDir,
      fallbackMajorMinor,
      signal,
    });
  }

  signal.throwIfAborted();
  pruneKernelCache(kernel, (path) => host.frontendPool.retireIdle(path));
  const sdk = discoverFlutterSdk(
    { vmVersion, kernelFormat: kernel.formatVersion },
    { env: host.env, homeDir: host.homeDir },
  );

  return host.frontendPool.acquire(sdk, kernel);
}

async function evaluateFlutterExpression(
  app: ConnectedApp,
  client: VmServiceClient,
  isolateId: string,
  targetLibId: string,
  expression: string,
  scope: Record<string, string>,
  control: EvalControl,
  sessionSignal: AbortSignal,
  onPinConsumed: () => void,
): Promise<EvalValue> {
  let evalResult: VmInstanceRef;
  try {
    evalResult = await client.call<VmInstanceRef>(
      "evaluate",
      {
        isolateId,
        targetId: targetLibId,
        expression,
        scope,
        disableBreakpoints: true,
      },
      sessionSignal,
      control.onSent,
    );
  } catch (err) {
    throwIfEvalSessionClosed(app, control.signal, "Session closed during Flutter evaluation");
    mapVmEvaluateError(err);
  }

  if (evalResult.type === "@Error" || evalResult.type === "Error") {
    if (evalResult.kind === "LanguageError") {
      throw new RpcProtocolError(
        "COMPILE_ERROR",
        evalResult.message || "Dart expression compilation failed",
        { execution: "not_started" },
      );
    }
    // The wrapper consumes pinId before running user code, so runtime failures need no release RPC.
    onPinConsumed();
    throw new RpcProtocolError(
      "EVAL_FAILED",
      evalResult.message || `Dart evaluation failed (${evalResult.kind ?? "error"})`,
      { execution: "failed" },
    );
  }
  if (evalResult.kind !== "String") {
    throw new RpcProtocolError(
      "PROTOCOL_MISMATCH",
      `Unexpected Flutter eval result kind: ${evalResult.kind ?? evalResult.type ?? "unknown"}`,
      { execution: "unknown" },
    );
  }

  onPinConsumed();
  let text: string;
  try {
    text = await readFullVmString(client, isolateId, evalResult, sessionSignal);
  } catch (err) {
    throwIfEvalSessionClosed(
      app,
      control.signal,
      "Session closed while reading Flutter eval result",
    );
    throw err;
  }

  return parseEvalValueJson(
    text,
    "Malformed JSON from Flutter eval encoder",
    "Invalid Flutter eval value payload",
  );
}

export async function executeFlutterEval(
  app: ConnectedApp,
  target: EvalTarget,
  request: FlutterEvalRequest,
  control: EvalControl,
  host: FlutterEvalHost | undefined,
): Promise<EvalValue> {
  const { code, library } = request;
  const bound = target.kind !== "unbound";
  const sessionSignal = AbortSignal.any([control.signal, app.connection.closedSignal]);

  const parsedSnippet = parseDartSnippet(code);
  if (!host) {
    throw new RpcProtocolError("INTERNAL", "Flutter eval host is not configured");
  }

  const resolved = await resolvePinnedTarget<FlutterEvalResolveResult>({
    app,
    method: SdkMethod.RUNTIME_FLUTTER_RESOLVE,
    params: (remaining) => {
      const pinTtlMs = bound
        ? Math.min(MAX_INT32, Math.max(MIN_PIN_TTL_MS, Math.ceil(remaining) + PIN_TTL_GRACE_MS))
        : undefined;
      return {
        target,
        ...(pinTtlMs !== undefined ? { pinTtlMs } : {}),
      } satisfies FlutterEvalResolveRpcParams;
    },
    bound,
    control,
    sessionSignal,
    guard: isFlutterEvalResolveResult,
    closedMessage: "Session closed during Flutter target resolution",
    invalidMessage: "Invalid SDK Flutter eval resolve result",
  });

  let forward: TcpForwardHandle | undefined;
  let client: VmServiceClient | undefined;
  let frontend: FrontendLease | undefined;
  let pinConsumed = false;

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
      frontend = await acquireExpressionCompiler(
        app,
        client,
        host,
        control.deadline,
        compilerSignal,
      );
      const { proc } = frontend;
      await proc.ensureInitialized(rootLibUri, compilerSignal);
      await client.registerCompileExpression(
        (params) => proc.compileExpression(params, compilerSignal),
        compilerSignal,
      );
    }

    const expression = formatDartSnippet(parsedSnippet, {
      pinId: resolved.pinId,
      nullBindings: bridgeCtx.nullBindings,
    });

    if (control.deadline - Date.now() <= 0) throw control.timeoutError;
    checkPreSendAbort(
      app,
      control.signal,
      bound,
      "Session closed before Flutter evaluation started",
    );

    return await evaluateFlutterExpression(
      app,
      client,
      resolved.isolateId,
      bridgeCtx.targetLibId,
      expression,
      bridgeCtx.scope,
      control,
      sessionSignal,
      () => {
        pinConsumed = true;
      },
    );
  } finally {
    if (client) {
      await client.close();
    }
    frontend?.release();
    if (forward) {
      await forward.close();
    }
    if (resolved.pinId && !pinConsumed) {
      await releasePinnedTarget(app, SdkMethod.RUNTIME_FLUTTER_RELEASE, resolved.pinId, {
        skip: app.hello.sdk.platform === "ios" && !app.foreground,
      });
    }
  }
}
