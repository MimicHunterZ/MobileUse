import {
  type InputLogs,
  type InputParams,
  type InputResult,
  SdkModule,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import {
  type ConnectedApp,
  hasUiMethod,
  type Registry,
  requireForeground,
} from "../session/registry.ts";
import { describeChanges } from "../snapshot/changes.ts";
import type { InputExecutionContext } from "./input-execution.ts";

export async function observeInput(
  registry: Registry,
  app: ConnectedApp,
  { signal, remaining }: InputExecutionContext,
  reply: RpcReplyOptions,
  receipt: InputResult,
  format: NonNullable<InputParams["format"]>,
  summarize: (() => InputLogs) | undefined,
): Promise<InputResult> {
  const finish = (result: InputResult): InputResult =>
    summarize ? { ...result, logs: summarize() } : result;
  if (!hasUiMethod(app, SdkModule.UI.GET_TREE)) return finish(receipt);
  reply.onFrameTooLarge = () => ({
    ...finish(receipt),
    ui: {
      kind: "unavailable",
      code: "INTERNAL",
      message: "UI observation exceeds the RPC frame size",
    },
  });
  try {
    requireForeground(app);
    const store = registry.snapshotStore(app);
    const { connection } = app;
    let result = receipt;
    await store.refresh(connection, signal, remaining(), {
      kind: "afterInput",
      reply,
      observe(current) {
        result = { ...receipt, ui: describeChanges(store.baseline(connection), current, format) };
        signal.throwIfAborted();
        remaining();
      },
      checkForeground: () => requireForeground(app),
    });
    return finish(result);
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    return {
      ...finish(receipt),
      ui: {
        kind: "unavailable",
        code: reason instanceof RpcProtocolError ? reason.code : "INTERNAL",
        message: reason instanceof Error ? reason.message : String(reason),
      },
    };
  }
}
