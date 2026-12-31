import {
  type EvalTarget,
  type EvalThread,
  type EvalValue,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";
import {
  checkPreSendAbort,
  createEvalSession,
  type EvalControl,
  requestNativeEval,
} from "./control.ts";
import { compileKotlin, rewriteEvalFailure } from "./kotlin.ts";

export async function executeAndroidEval(
  app: ConnectedApp,
  target: EvalTarget,
  params: { code: string; file?: string; thread: EvalThread },
  control: EvalControl,
  home?: string,
): Promise<EvalValue> {
  const session = createEvalSession(app, target, control);
  const { dex, lineMap } = await compileKotlin(
    params.code,
    session.sessionSignal,
    home,
    params.file,
  ).catch((error: unknown) => {
    checkPreSendAbort(app, control.signal, session.bound, "Session closed during compilation");
    throw error;
  });
  try {
    return await requestNativeEval(session, {
      method: SdkMethod.RUNTIME_EVAL,
      params: { dex, thread: params.thread, target },
    });
  } catch (error) {
    if (error instanceof RpcRemoteError && error.code === "EVAL_FAILED") {
      const mapped = rewriteEvalFailure(error.message, lineMap);
      if (mapped !== error.message) {
        throw new RpcRemoteError(error.code, mapped, error.data);
      }
    }
    throw error;
  }
}
