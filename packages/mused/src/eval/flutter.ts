import { randomInt } from "node:crypto";
import {
  type EvalTarget,
  type EvalValue,
  type FlutterEvalReleaseParams,
  type FlutterEvalResolveParams,
  type FlutterEvalResolveResult,
  isEvalValue,
  isFlutterEvalReleaseResult,
  isFlutterEvalResolveResult,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { TcpForwardHandle } from "../discovery/adb-forwards.ts";
import { type ConnectedApp, requireForeground } from "../session/registry.ts";
import { type EvalControl, sessionClosedError, throwIfEvalSessionClosed } from "./control.ts";
import { prepareDartSnippet } from "./dart.ts";
import type { CompileExpressionParams, FrontendServerPool } from "./flutter-frontend.ts";
import {
  type AdbExecutor,
  extractAndroidKernelBlob,
  type IosAppContainerResolver,
  resolveIosKernelBlob,
} from "./flutter-kernel.ts";
import { discoverFlutterSdk, parseVmDartVersion } from "./flutter-toolchain.ts";
import {
  probeVmServiceWsUri,
  readFullVmString,
  resolveBridgeContext,
  resolveTargetLibrary,
  type ServiceRegistrations,
  subscribeServiceRegistrations,
  type VmIsolate,
  VmRpcError,
  VmServiceClient,
} from "./flutter-vm.ts";

const RELEASE_TIMEOUT_MS = 2000;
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

const connectionSessions = new WeakMap<RpcConnection, number>();
const issuedSessionIds = new Set<number>();

function sessionIdFor(connection: RpcConnection): number {
  let id = connectionSessions.get(connection);
  if (id === undefined) {
    do {
      id = randomInt(1, MAX_INT32);
    } while (issuedSessionIds.has(id));
    issuedSessionIds.add(id);
    connectionSessions.set(connection, id);
  }
  return id;
}

function parseVmServiceUrl(rawUri: string): { url: URL; port: number } {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid Flutter VM Service URI: ${rawUri}`);
  }
  const port = Number.parseInt(parsed.port, 10);
  if (!Number.isSafeInteger(port) || port <= 0 || port > 65535) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", `Missing port in VM Service URI: ${rawUri}`);
  }
  return { url: parsed, port };
}

function formatVmServiceWsUri(url: URL, host: string, port: number): string {
  const rewritten = new URL(url.toString());
  rewritten.hostname = host;
  rewritten.port = String(port);
  return rewritten.toString();
}

async function resolveFlutterTarget(
  app: ConnectedApp,
  target: EvalTarget,
  session: number,
  control: EvalControl,
  sessionSignal: AbortSignal,
): Promise<FlutterEvalResolveResult> {
  const bound = target.kind !== "unbound";
  const remaining = control.deadline - Date.now();
  if (remaining <= 0) throw control.timeoutError;
  const pinTtlMs = bound
    ? Math.min(MAX_INT32, Math.max(MIN_PIN_TTL_MS, Math.ceil(remaining) + PIN_TTL_GRACE_MS))
    : undefined;

  let raw: unknown;
  try {
    raw = await app.connection.request(
      SdkMethod.RUNTIME_FLUTTER_RESOLVE,
      {
        target,
        session,
        ...(pinTtlMs !== undefined ? { pinTtlMs } : {}),
      } satisfies FlutterEvalResolveParams,
      { timeoutMs: remaining, signal: sessionSignal },
    );
  } catch (err) {
    const wasClosed = app.connection.isClosed;
    if (bound && !(err instanceof RpcRemoteError) && !wasClosed) {
      app.connection.close();
    }
    control.signal.throwIfAborted();
    if (wasClosed) {
      throw sessionClosedError(bound, "Session closed during Flutter target resolution");
    }
    throw err;
  }

  if (!isFlutterEvalResolveResult(bound, raw)) {
    if (bound && !app.connection.isClosed) {
      app.connection.close();
    }
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK Flutter eval resolve result");
  }
  return raw;
}

async function releaseFlutterPin(app: ConnectedApp, pinId: string | undefined): Promise<void> {
  if (!pinId || app.connection.isClosed) return;
  if (app.hello.sdk.platform === "ios" && !app.foreground) return;
  try {
    const res = await app.connection.request(
      SdkMethod.RUNTIME_FLUTTER_RELEASE,
      { pinId } satisfies FlutterEvalReleaseParams,
      { timeoutMs: RELEASE_TIMEOUT_MS },
    );
    if (!isFlutterEvalReleaseResult(res)) {
      app.connection.close();
    }
  } catch {
    app.connection.close();
  }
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
  const checkPreSendAbort = (message: string) => {
    control.signal.throwIfAborted();
    if (app.connection.isClosed) {
      throw sessionClosedError(bound, message);
    }
  };

  prepareDartSnippet(code);
  if (app.hello.sdk.platform === "ios") {
    requireForeground(app);
  }

  const session = sessionIdFor(app.connection);
  const resolved = await resolveFlutterTarget(app, target, session, control, sessionSignal);

  let forward: TcpForwardHandle | undefined;
  let client: VmServiceClient | undefined;
  let services: ServiceRegistrations | undefined;
  let pinConsumed = false;

  try {
    if (!host) {
      throw new RpcProtocolError("INTERNAL", "Flutter eval host is not configured");
    }
    checkPreSendAbort("Session closed before connecting to Dart VM Service");
    if (!control.isCurrentApp()) {
      throw sessionClosedError(bound, "App changed before connecting to Dart VM Service");
    }

    let activeWsUri: string;
    if (app.hello.sdk.platform === "android") {
      if (!host.openAndroidTcpForward) {
        throw new RpcProtocolError(
          "INTERNAL",
          "Android ADB transport is unavailable for Flutter eval",
        );
      }
      const { url: vmUrl, port: devicePort } = parseVmServiceUrl(resolved.vmServiceUri);
      forward = await host.openAndroidTcpForward(app.deviceId, devicePort);
      const forwardedWsUri = formatVmServiceWsUri(vmUrl, forward.host, forward.port);
      const probed = await probeVmServiceWsUri(forwardedWsUri, sessionSignal);
      if (probed.kind === "redirect") {
        activeWsUri = probed.wsUri;
        await forward.close();
        forward = undefined;
      } else if (probed.kind === "ready") {
        activeWsUri = probed.wsUri;
      } else {
        // After flutter attach calls _yieldControlToDDS on Android, Dart's Service.getInfo()
        // reports the host-side DDS URI directly, so the device port does not exist.
        const hostWsUri = formatVmServiceWsUri(vmUrl, "127.0.0.1", devicePort);
        const hostProbed = await probeVmServiceWsUri(hostWsUri, sessionSignal);
        if (hostProbed.kind === "ready" || hostProbed.kind === "redirect") {
          activeWsUri = hostProbed.wsUri;
          await forward.close();
          forward = undefined;
        } else {
          activeWsUri = forwardedWsUri;
        }
      }
    } else if (app.hello.sdk.platform === "ios") {
      // Re-check foreground right before touching the simulator VM Service port to avoid hanging a suspended isolate.
      requireForeground(app);
      const { url: vmUrl, port: devicePort } = parseVmServiceUrl(resolved.vmServiceUri);
      const wsUri = formatVmServiceWsUri(vmUrl, "127.0.0.1", devicePort);
      const probed = await probeVmServiceWsUri(wsUri, sessionSignal);
      if (probed.kind === "unreachable") {
        throw new RpcProtocolError(
          "DISCONNECTED",
          `Failed to connect to Dart VM Service at ${wsUri}`,
          { execution: "not_started" },
        );
      }
      activeWsUri = probed.wsUri;
    } else {
      throw new RpcProtocolError(
        "UNSUPPORTED",
        `Unsupported Flutter eval host platform: ${app.hello.sdk.platform}`,
      );
    }

    let compileCallback: ((params: CompileExpressionParams) => Promise<string>) | undefined;
    client = new VmServiceClient(activeWsUri, async (compileParams) => {
      if (!compileCallback) {
        throw new RpcProtocolError("INTERNAL", "Expression compiler not initialized");
      }
      return compileCallback(compileParams);
    });
    await client.connect(sessionSignal);
    services = await subscribeServiceRegistrations(client, sessionSignal);

    const vm = await client.call<{ version?: string }>("getVM", {}, sessionSignal);
    const vmVersion = vm.version ?? "";
    const dartVer = parseVmDartVersion(vmVersion);
    const fallbackMajorMinor = dartVer ? dartVer.split(".").slice(0, 2).join(".") : "3.0";

    const isolate = await client.call<VmIsolate>(
      "getIsolate",
      { isolateId: resolved.isolateId },
      sessionSignal,
    );
    if (!isolate.rootLib?.id || !isolate.rootLib?.uri) {
      throw new RpcProtocolError("INTERNAL", "Target Flutter isolate has no root library");
    }

    const bridgeCtx = await resolveBridgeContext(
      client,
      resolved.isolateId,
      isolate,
      resolved.pinId,
      target.kind === "node",
      sessionSignal,
    );
    const targetLib = resolveTargetLibrary(isolate, library, bridgeCtx.defaultLibraryUri);

    if (!services.hasService("compileExpression")) {
      const remainingForKernel = Math.max(1000, control.deadline - Date.now());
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
          signal: sessionSignal,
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
          signal: sessionSignal,
        });
      }

      const sdk = discoverFlutterSdk(
        { vmVersion, kernelFormat: kernel.formatVersion },
        { env: host.env, homeDir: host.homeDir },
      );

      const poolKey = `${app.appId}:${kernel.fingerprint}:${sdk.sdkDir}`;
      const frontend = host.frontendPool.acquire(
        poolKey,
        sdk,
        kernel.kernelBlobPath,
        kernel.packageConfigPath,
      );
      await frontend.ensureInitialized(isolate.rootLib.uri, sessionSignal);
      compileCallback = (compileParams) => frontend.compileExpression(compileParams, sessionSignal);

      await client.call(
        "registerService",
        { service: "compileExpression", alias: "mobileuse" },
        sessionSignal,
      );
    }

    const prepared = prepareDartSnippet(code, {
      pinId: resolved.pinId,
      nullBindings: bridgeCtx.nullBindings,
    });

    if (control.deadline - Date.now() <= 0) throw control.timeoutError;
    checkPreSendAbort("Session closed before Flutter evaluation started");

    let evalResult: {
      type?: string;
      kind?: string;
      id?: string;
      length?: number;
      message?: string;
      valueAsString?: string;
      valueAsStringIsTruncated?: boolean;
    };
    try {
      evalResult = await client.call(
        "evaluate",
        {
          isolateId: resolved.isolateId,
          targetId: targetLib.id,
          expression: prepared.expression,
          scope: bridgeCtx.scope,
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
      pinConsumed = true;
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

    pinConsumed = true;
    let text: string;
    try {
      text = await readFullVmString(client, resolved.isolateId, evalResult, sessionSignal);
    } catch (err) {
      throwIfEvalSessionClosed(
        app,
        control.signal,
        "Session closed while reading Flutter eval result",
      );
      throw err;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Malformed JSON from Flutter eval encoder", {
        execution: "unknown",
      });
    }
    if (!isEvalValue(parsed)) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid Flutter eval value payload", {
        execution: "unknown",
      });
    }
    return parsed;
  } finally {
    services?.dispose();
    if (client) {
      await client.close();
    }
    if (forward) {
      await forward.close();
    }
    if (resolved.pinId && !pinConsumed) {
      await releaseFlutterPin(app, resolved.pinId);
    }
  }
}
