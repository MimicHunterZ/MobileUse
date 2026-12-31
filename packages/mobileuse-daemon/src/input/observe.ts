import { type InputParams, type InputResult, SdkModule } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, hasUiMethod, requireForeground } from "../session/registry.ts";
import { describeChanges } from "../snapshot/changes.ts";
import type { SnapshotStores } from "../snapshot/snapshot-stores.ts";
import type { InputExecutionContext } from "./input-execution.ts";

export async function observeInput(
  snapshots: Pick<SnapshotStores, "snapshotStore">,
  app: ConnectedApp,
  { signal, remaining }: InputExecutionContext,
  reply: RpcReplyOptions,
  receipt: InputResult,
  format: NonNullable<InputParams["format"]>,
): Promise<InputResult> {
  if (!hasUiMethod(app, SdkModule.UI.GET_TREE)) {
    if (receipt.via !== "sdk") return receipt;
    return {
      ...receipt,
      ui: { kind: "unavailable", code: "UNSUPPORTED", message: "UI capture unavailable" },
    };
  }
  reply.onFrameTooLarge = () => ({
    ...receipt,
    ui: {
      kind: "unavailable",
      code: "INTERNAL",
      message: "UI observation exceeds the RPC frame size",
    },
  });
  try {
    signal.throwIfAborted();
    requireForeground(app);
    const store = snapshots.snapshotStore(app);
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
    return result;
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
