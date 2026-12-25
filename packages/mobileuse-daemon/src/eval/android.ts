import {
  type AndroidEvalParams,
  type EvalTarget,
  type EvalThread,
  type EvalValue,
  isEvalValue,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";
import { type EvalControl, sessionClosedError, throwIfEvalSessionClosed } from "./control.ts";
import { compileKotlin } from "./kotlin.ts";

export async function executeAndroidEval(
  app: ConnectedApp,
  target: EvalTarget,
  params: { code: string; thread: EvalThread },
  control: EvalControl,
): Promise<EvalValue> {
  const { deadline, signal, timeoutError, isCurrentApp, onSent } = control;
  const bound = target.kind !== "unbound";
  const compiling = AbortSignal.any([signal, app.connection.closedSignal]);
  const dex = await compileKotlin(params.code, compiling).finally(() => {
    signal.throwIfAborted();
    if (bound && app.connection.isClosed) {
      throw sessionClosedError(true, "Session changed during compilation");
    }
  });

  if (app.connection.isClosed) {
    throw sessionClosedError(bound, "Session closed during compilation");
  }
  signal.throwIfAborted();
  if (!isCurrentApp()) {
    throw sessionClosedError(bound, "App changed during compilation");
  }

  const remaining = deadline - Date.now();
  if (remaining <= 0) throw timeoutError;

  const request: AndroidEvalParams = {
    dex,
    thread: params.thread,
    target,
  };
  let response: unknown;
  try {
    response = await app.connection.request(SdkMethod.RUNTIME_EVAL, request, {
      timeoutMs: remaining,
      signal: compiling,
      onSent,
    });
  } catch (err) {
    throwIfEvalSessionClosed(app, signal, "Session closed during evaluation");
    throw err;
  }

  if (!isEvalValue(response)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval result");
  }
  return response;
}
