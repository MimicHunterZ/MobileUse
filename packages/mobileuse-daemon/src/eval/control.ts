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

export function sessionClosedError(bound: boolean, message: string): RpcProtocolError {
  return new RpcProtocolError(bound ? "STALE_REF" : "DISCONNECTED", message);
}

export function throwIfEvalSessionClosed(
  app: ConnectedApp,
  signal: AbortSignal,
  message: string,
): void {
  signal.throwIfAborted();
  if (app.connection.isClosed) {
    throw new RpcProtocolError("DISCONNECTED", message);
  }
}

export function checkPreSendAbort(
  app: ConnectedApp,
  signal: AbortSignal,
  bound: boolean,
  message: string,
): void {
  signal.throwIfAborted();
  if (app.connection.isClosed) {
    throw sessionClosedError(bound, message);
  }
}

export interface EvalSession {
  app: ConnectedApp;
  target: EvalTarget;
  bound: boolean;
  control: EvalControl;
  sessionSignal: AbortSignal;
}

export function createEvalSession(
  app: ConnectedApp,
  target: EvalTarget,
  control: EvalControl,
): EvalSession {
  return {
    app,
    target,
    control,
    bound: target.kind !== "unbound",
    sessionSignal: AbortSignal.any([control.signal, app.connection.closedSignal]),
  };
}

export function remainingEvalMs(control: EvalControl): number {
  const remaining = control.deadline - Date.now();
  if (remaining <= 0) throw control.timeoutError;
  return remaining;
}

export function checkEvalStart({ app, bound, control }: EvalSession): number {
  checkPreSendAbort(app, control.signal, bound, "Session closed before evaluation started");
  if (!control.isCurrentApp())
    throw sessionClosedError(bound, "App changed before evaluation started");
  if (app.hello.sdk.platform === "ios") requireForeground(app);
  return remainingEvalMs(control);
}

type NativeEvalRequest =
  | { method: typeof SdkMethod.RUNTIME_EVAL; params: AndroidEvalParams }
  | { method: typeof SdkMethod.RUNTIME_EXECUTE; params: IosEvalExecuteParams };

export async function requestNativeEval(
  session: EvalSession,
  request: NativeEvalRequest,
): Promise<EvalValue> {
  const { app, control, sessionSignal } = session;
  const timeoutMs = checkEvalStart(session);
  let value: unknown;
  try {
    value = await app.connection.request(request.method, request.params, {
      timeoutMs,
      signal: sessionSignal,
      onSent: control.onSent,
    });
  } catch (err) {
    throwIfEvalSessionClosed(app, control.signal, "Session closed during evaluation");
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
export async function resolvePinnedTarget(
  runtime: PinProtocol,
  { app, target, control, sessionSignal, bound }: EvalSession,
) {
  const { method, release, params, guard } = pinProtocols[runtime];
  const closeOnLostPin = runtime === "ios" || bound;
  const remaining = remainingEvalMs(control);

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
      throw sessionClosedError(bound, `Session closed during ${method}`);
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
