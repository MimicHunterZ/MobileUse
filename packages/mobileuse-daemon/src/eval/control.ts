import {
  type AndroidEvalParams,
  type EvalReleaseParams,
  type EvalTarget,
  type EvalValue,
  type FlutterEvalResolveResult,
  type FlutterEvalResolveRpcParams,
  type IosEvalExecuteParams,
  type IosEvalResolveParams,
  type IosEvalResolveResult,
  isEvalReleaseResult,
  isEvalValue,
  isFlutterEvalResolveResult,
  isIosEvalResolveResult,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, requireForeground } from "../session/registry.ts";

const RELEASE_TIMEOUT_MS = 2000;

export interface EvalControl {
  deadline: number;
  signal: AbortSignal;
  timeoutError: RpcProtocolError;
  isCurrentApp: () => boolean;
  onSent: () => void;
}

export type EvalSession = ReturnType<typeof createEvalSession>;

export function createEvalSession(app: ConnectedApp, target: EvalTarget, control: EvalControl) {
  const bound = target.kind !== "unbound";
  function closedError(message: string) {
    return new RpcProtocolError(bound ? "STALE_REF" : "DISCONNECTED", message);
  }

  // Once the snippet may have run, a lost connection cannot prove a stale target.
  function checkConnection(stage: "preparing" | "executing", message: string) {
    control.signal.throwIfAborted();
    if (!app.connection.isClosed) return;
    throw stage === "preparing"
      ? closedError(message)
      : new RpcProtocolError("DISCONNECTED", message);
  }

  function checkPreparing(message = "Session closed before evaluation started") {
    checkConnection("preparing", message);
  }

  function remaining() {
    const ms = control.deadline - Date.now();
    if (ms <= 0) throw control.timeoutError;
    return ms;
  }

  return {
    app,
    target,
    bound,
    control,
    sessionSignal: AbortSignal.any([control.signal, app.connection.closedSignal]),
    closedError,
    checkPreparing,
    remaining,
    checkExecuting(message = "Session closed during evaluation") {
      checkConnection("executing", message);
    },
    checkStart() {
      checkPreparing();
      if (!control.isCurrentApp()) throw closedError("App changed before evaluation started");
      if (app.hello.sdk.platform === "ios") requireForeground(app);
      return remaining();
    },
  };
}

type NativeEvalRequest =
  | { method: typeof SdkMethod.RUNTIME_EVAL; params: AndroidEvalParams }
  | { method: typeof SdkMethod.RUNTIME_EXECUTE; params: IosEvalExecuteParams };

export async function requestNativeEval(
  session: EvalSession,
  request: NativeEvalRequest,
): Promise<EvalValue> {
  const { app, control, sessionSignal } = session;
  const timeoutMs = session.checkStart();
  let value: unknown;
  try {
    value = await app.connection.request(request.method, request.params, {
      timeoutMs,
      signal: sessionSignal,
      onSent: control.onSent,
    });
  } catch (err) {
    session.checkExecuting();
    throw err;
  }
  return checkedEvalValue(value);
}

export function checkedEvalValue(value: unknown): EvalValue {
  if (!isEvalValue(value)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid eval result", {
      execution: "unknown",
    });
  }
  return value;
}

const MIN_PIN_TTL_MS = 15_000;
const PIN_TTL_GRACE_MS = 5_000;
const MAX_INT32 = 0x7fffffff;

const pinProtocols = {
  flutter: {
    method: SdkMethod.RUNTIME_FLUTTER_RESOLVE,
    release: SdkMethod.RUNTIME_FLUTTER_RELEASE,
    guard: (_bound: boolean, raw: unknown) => isFlutterEvalResolveResult(raw),
    params(target: EvalTarget, remaining: number): FlutterEvalResolveRpcParams {
      const pinTtlMs = Math.min(
        MAX_INT32,
        Math.max(MIN_PIN_TTL_MS, Math.ceil(remaining) + PIN_TTL_GRACE_MS),
      );
      return { target, pinTtlMs };
    },
  },
  ios: {
    method: SdkMethod.RUNTIME_RESOLVE,
    release: SdkMethod.RUNTIME_RELEASE,
    guard: isIosEvalResolveResult,
    params: (target: EvalTarget): IosEvalResolveParams => ({ target }),
  },
} as const;

type PinProtocol = keyof typeof pinProtocols;
type Pinned<T> = T & { release(): Promise<void> };

export function resolvePinnedTarget(
  runtime: "flutter",
  ctx: EvalSession,
): Promise<Pinned<FlutterEvalResolveResult>>;
export function resolvePinnedTarget(
  runtime: "ios",
  ctx: EvalSession,
): Promise<Pinned<IosEvalResolveResult>>;
export async function resolvePinnedTarget(runtime: PinProtocol, session: EvalSession) {
  const { app, target, control, sessionSignal, bound } = session;
  const { method, release, params, guard } = pinProtocols[runtime];
  const closeOnLostPin = runtime === "ios" || bound;
  const remaining = session.remaining();

  let raw: unknown;
  try {
    raw = await app.connection.request(method, params(target, remaining), {
      timeoutMs: remaining,
      signal: sessionSignal,
    });
  } catch (err) {
    const wasClosed = app.connection.isClosed;
    if (closeOnLostPin && !(err instanceof RpcRemoteError) && !wasClosed) {
      // Unbound Flutter pins expire without holding a target or registered code.
      app.connection.close();
    }
    control.signal.throwIfAborted();
    if (wasClosed) {
      throw session.closedError(`Session closed during ${method}`);
    }
    throw err;
  }

  if (!guard(bound, raw)) {
    if (closeOnLostPin && !app.connection.isClosed) {
      app.connection.close();
    }
    throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid SDK ${method} result`);
  }
  return { ...raw, release: () => releasePinnedTarget(app, release, raw.pinId) };
}

async function releasePinnedTarget(
  app: ConnectedApp,
  method: (typeof pinProtocols)[PinProtocol]["release"],
  pinId: string,
): Promise<void> {
  if (app.connection.isClosed) return;
  try {
    const res = await app.connection.request(method, { pinId } satisfies EvalReleaseParams, {
      timeoutMs: RELEASE_TIMEOUT_MS,
    });
    if (!isEvalReleaseResult(res)) {
      app.connection.close();
    }
  } catch {
    // Close the session if pin release fails so strong references are not leaked.
    app.connection.close();
  }
}
