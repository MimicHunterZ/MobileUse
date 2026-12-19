import { type InputResult, SdkModule } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, type Registry, requireForeground } from "../session/registry.ts";
import { describeChanges } from "../snapshot/changes.ts";
import type { InputExecutionContext } from "./input-execution.ts";

export async function observeInput(
  registry: Registry,
  app: ConnectedApp,
  { signal, remaining }: InputExecutionContext,
  reply: RpcReplyOptions,
  receipt: InputResult,
): Promise<InputResult> {
  if (
    !app.hello.modules.some(
      (m) => m.name === SdkModule.UI.NAME && m.methods.includes(SdkModule.UI.GET_TREE),
    )
  )
    return receipt;
  try {
    requireForeground(app);
    const store = registry.snapshotStore(app);
    const { connection } = app;
    const snapshot = await store.refresh(connection, signal, remaining(), {
      refs: [],
      afterInput: true,
    });
    requireForeground(app);
    const ui = describeChanges(store.baseline(connection), snapshot);
    signal.throwIfAborted();
    remaining();
    reply.onSent = () => store.presented(connection, snapshot);
    reply.onFrameTooLarge = () => ({
      ...receipt,
      ui: {
        kind: "unavailable",
        code: "INTERNAL",
        message: "UI observation exceeds the RPC frame size",
      },
    });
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
