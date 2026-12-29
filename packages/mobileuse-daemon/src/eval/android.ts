import {
  type EvalTarget,
  type EvalThread,
  type EvalValue,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import type { ConnectedApp } from "../session/registry.ts";
import {
  checkPreSendAbort,
  createEvalSession,
  type EvalControl,
  requestNativeEval,
} from "./control.ts";
import { compileKotlin } from "./kotlin.ts";

export async function executeAndroidEval(
  app: ConnectedApp,
  target: EvalTarget,
  params: { code: string; thread: EvalThread },
  control: EvalControl,
  home?: string,
): Promise<EvalValue> {
  const session = createEvalSession(app, target, control);
  const dex = await compileKotlin(params.code, session.sessionSignal, home).catch(
    (error: unknown) => {
      checkPreSendAbort(app, control.signal, session.bound, "Session closed during compilation");
      throw error;
    },
  );
  return requestNativeEval(session, {
    method: SdkMethod.RUNTIME_EVAL,
    params: { dex, thread: params.thread, target },
  });
}
