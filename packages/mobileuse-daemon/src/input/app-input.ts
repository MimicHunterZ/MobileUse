import {
  DEFAULT_INPUT_FORMAT,
  type EditorInput,
  type InputParams,
  type InputResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import type { AppLink } from "../session/app-link.ts";
import { type Registry, requireForeground } from "../session/registry.ts";
import type { SnapshotStores } from "../snapshot/snapshot-stores.ts";
import { prepareEditor } from "./editor.ts";
import type { InputExecutionContext } from "./input-execution.ts";
import { LiveResolver } from "./live-resolver.ts";
import { observeInput } from "./observe.ts";
import type { TargetRefs } from "./target-resolver.ts";

export type BindApp = ReturnType<typeof bindAppInput>;
export type AppBinding = Awaited<ReturnType<BindApp>>;

export function bindAppInput(
  registry: Pick<Registry, "resolveApp">,
  link: Pick<AppLink, "scanApps">,
  snapshots: Pick<SnapshotStores, "snapshotStore">,
) {
  const resolver = new LiveResolver(snapshots);
  return async (
    params: InputParams,
    refs: TargetRefs | undefined,
    context: InputExecutionContext,
    check: () => void,
  ) => {
    const { deviceId, signal, remaining } = context;
    const mismatches = await link.scanApps(deviceId, signal);
    check();
    const app = registry.resolveApp(deviceId, params.app, mismatches);
    requireForeground(app);
    const targets = refs ? await resolver.resolve(app, refs, signal, remaining()) : undefined;
    return {
      app,
      targets,
      checkSession() {
        if (app.connection.isClosed || registry.resolveApp(deviceId, params.app) !== app)
          throw new RpcProtocolError(
            refs ? "STALE_REF" : "DISCONNECTED",
            "App changed during input preparation",
          );
        requireForeground(app);
      },
      editor: (input: EditorInput, checkBeforeSend: () => void) =>
        prepareEditor(app, input, checkBeforeSend),
      observe: (receipt: InputResult, reply: RpcReplyOptions) =>
        observeInput(
          snapshots,
          app,
          context,
          reply,
          receipt,
          params.format ?? DEFAULT_INPUT_FORMAT,
        ),
    };
  };
}
