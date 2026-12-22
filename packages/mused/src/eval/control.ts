import {
  type EvalReleaseParams,
  type EvalValue,
  isEvalReleaseResult,
  isEvalValue,
  type JsonValue,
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

export interface ResolvePinnedTargetOptions<T> {
  app: ConnectedApp;
  method: string;
  params: Record<string, JsonValue> | ((remainingMs: number) => Record<string, JsonValue>);
  bound: boolean;
  control: EvalControl;
  sessionSignal: AbortSignal;
  guard: (bound: boolean, raw: unknown) => raw is T;
  closedMessage: string;
  invalidMessage: string;
}

export async function resolvePinnedTarget<T>(options: ResolvePinnedTargetOptions<T>): Promise<T> {
  const {
    app,
    method,
    params,
    bound,
    control,
    sessionSignal,
    guard,
    closedMessage,
    invalidMessage,
  } = options;
  const remaining = control.deadline - Date.now();
  if (remaining <= 0) throw control.timeoutError;

  let raw: unknown;
  try {
    const requestParams = typeof params === "function" ? params(remaining) : params;
    raw = await app.connection.request(method, requestParams, {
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
      throw sessionClosedError(bound, closedMessage);
    }
    throw err;
  }

  if (!guard(bound, raw)) {
    if (bound && !app.connection.isClosed) {
      app.connection.close();
    }
    throw new RpcProtocolError("PROTOCOL_MISMATCH", invalidMessage);
  }
  return raw;
}

export async function releasePinnedTarget(
  app: ConnectedApp,
  method: string,
  pinId: string | undefined,
  options?: { skip?: boolean },
): Promise<void> {
  if (!pinId || app.connection.isClosed || options?.skip) return;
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
