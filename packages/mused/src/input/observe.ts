import { type InputResult, type InputUi, SdkModule } from "@mimichunterz/mobileuse-protocol";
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
): Promise<InputResult> {
  if (!hasUiMethod(app, SdkModule.UI.GET_TREE)) return receipt;
  reply.onFrameTooLarge = () => ({
    ...receipt,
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
    let ui: InputUi | undefined;
    const snapshot = await store.refresh(connection, signal, remaining(), {
      afterInput(current) {
        ui = describeChanges(store.baseline(connection), current);
        signal.throwIfAborted();
        remaining();
      },
      checkForeground: () => requireForeground(app),
    });
    reply.onFinish = store.pendingPresentation(connection, snapshot);
    return { ...receipt, ui };
  } catch (error) {
    const reason = signal.aborted ? signal.reason : error;
    return {
      ...receipt,
      ui: {
        kind: "unavailable",
        code: reason instanceof RpcProtocolError ? reason.code : "INTERNAL",
        message: reason instanceof Error ? reason.message : String(reason),
      },
    };
  }
}
