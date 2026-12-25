import {
  type EvalReleaseParams,
  type EvalTarget,
  type EvalValue,
  type FlutterEvalResolveResult,
  type FlutterEvalResolveRpcParams,
  type IosEvalResolveParams,
  type IosEvalResolveResult,
  isEvalReleaseResult,
  isEvalValue,
  isFlutterEvalResolveResult,
  isIosEvalResolveResult,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";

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

interface PinContext {
  app: ConnectedApp;
  target: EvalTarget;
  control: EvalControl;
  sessionSignal: AbortSignal;
}

const MIN_PIN_TTL_MS = 15_000;
const PIN_TTL_GRACE_MS = 5_000;
const MAX_INT32 = 0x7fffffff;

const pinProtocols = {
  flutter: {
    method: SdkMethod.RUNTIME_FLUTTER_RESOLVE,
    release: SdkMethod.RUNTIME_FLUTTER_RELEASE,
    guard: isFlutterEvalResolveResult,
    params(target: EvalTarget, remaining: number): FlutterEvalResolveRpcParams {
      if (target.kind === "unbound") return { target };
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
  ctx: PinContext,
): Promise<Pinned<FlutterEvalResolveResult>>;
export function resolvePinnedTarget(
  runtime: "ios",
  ctx: PinContext,
): Promise<Pinned<IosEvalResolveResult>>;
export async function resolvePinnedTarget(
  runtime: PinProtocol,
  { app, target, control, sessionSignal }: PinContext,
) {
  const { method, release, params, guard } = pinProtocols[runtime];
  const bound = target.kind !== "unbound";
  const remaining = control.deadline - Date.now();
  if (remaining <= 0) throw control.timeoutError;

  let raw: unknown;
  try {
    raw = await app.connection.request(method, params(target, remaining), {
      timeoutMs: remaining,
      signal: sessionSignal,
    });
  } catch (err) {
    const wasClosed = app.connection.isClosed;
    if (bound && !(err instanceof RpcRemoteError) && !wasClosed) {
      // Close the session if an in-flight resolve was aborted so any minted pin cannot leak.
      app.connection.close();
    }
    control.signal.throwIfAborted();
    if (wasClosed) {
      throw sessionClosedError(bound, `Session closed during ${method}`);
    }
    throw err;
  }

  if (!guard(bound, raw)) {
    if (bound && !app.connection.isClosed) {
      app.connection.close();
    }
    throw new RpcProtocolError("PROTOCOL_MISMATCH", `Invalid SDK ${method} result`);
  }
  return { ...raw, release: () => releasePinnedTarget(app, release, raw.pinId) };
}

async function releasePinnedTarget(
  app: ConnectedApp,
  method: (typeof pinProtocols)[PinProtocol]["release"],
  pinId: string | undefined,
): Promise<void> {
  if (!pinId || app.connection.isClosed) return;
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

export function parseEvalValueJson(
  text: string,
  malformedMessage: string,
  invalidMessage: string,
): EvalValue {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", malformedMessage, { execution: "unknown" });
  }
  if (!isEvalValue(parsed)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", invalidMessage, { execution: "unknown" });
  }
  return parsed;
}
