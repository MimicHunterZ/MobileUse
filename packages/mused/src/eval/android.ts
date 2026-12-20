import {
  type AndroidEvalParams,
  type EvalParams,
  type EvalTarget,
  type EvalValue,
  isEvalValue,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";
import type { EvalControl } from "./execute.ts";
import { compileKotlin } from "./kotlin.ts";

export async function executeAndroidEval(
  app: ConnectedApp,
  target: EvalTarget,
  params: Pick<EvalParams, "code" | "thread">,
  control: EvalControl,
): Promise<EvalValue> {
  const { deadline, signal, timeoutError, isCurrentApp, onSent } = control;
  const bound = target.kind !== "unbound";
  const compiling = AbortSignal.any([signal, app.connection.closedSignal]);
  const dex = await compileKotlin(params.code, compiling).finally(() => {
    signal.throwIfAborted();
    if (bound && app.connection.isClosed) {
      throw new RpcProtocolError("STALE_REF", "Session changed during compilation");
    }
  });

  if (app.connection.isClosed) {
    throw new RpcProtocolError(
      bound ? "STALE_REF" : "DISCONNECTED",
      "Session closed during compilation",
    );
  }
  signal.throwIfAborted();
  if (!isCurrentApp()) {
    throw new RpcProtocolError(
      bound ? "STALE_REF" : "DISCONNECTED",
      "App changed during compilation",
    );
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
    signal.throwIfAborted();
    if (app.connection.isClosed) {
      throw new RpcProtocolError("DISCONNECTED", "Session closed during evaluation");
    }
    throw err;
  }

  if (!isEvalValue(response)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval result");
  }
  return response;
}
