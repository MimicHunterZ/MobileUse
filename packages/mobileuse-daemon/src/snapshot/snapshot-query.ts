import {
  DEFAULT_TREE_FORMAT,
  type FindParams,
  type FindResult,
  isUiLocateResult,
  type LocateParams,
  type LocateResult,
  SdkMethod,
  SdkModule,
  type TreeGetJsonResult,
  type TreeGetParams,
  type TreeGetTextResult,
  type TreeGetYamlResult,
  type UiLocateParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { LockManager } from "../lock-manager.ts";
import type { RequestContext } from "../request.ts";
import type { AppLink } from "../session/app-link.ts";
import {
  type ConnectedApp,
  hasUiMethod,
  type Registry,
  requireForeground,
} from "../session/registry.ts";
import { serializeTreeJson, serializeTreeText, serializeTreeYaml } from "../tree/tree-service.ts";
import { findNodes } from "./find.ts";
import { symbolizeCreation } from "./ios-symbols.ts";
import type { SnapshotRead, SnapshotStore } from "./snapshot-store.ts";
import type { SnapshotStores } from "./snapshot-stores.ts";

type CaptureContext = Pick<RequestContext, "timeoutMs" | "signal" | "reply">;
type Queue = Pick<LockManager, "enqueueLocked">;
type Applications = Pick<Registry, "resolveApp">;
type Discovery = Pick<AppLink, "scanApps">;
type Snapshots = Pick<SnapshotStores, "snapshotStore" | "locateTarget">;

// Leave time for the SDK timeout response to reach the CLI.
const SDK_TIMEOUT_MARGIN_MS = 200;

export class SnapshotQuery {
  private readonly locks: Queue;
  private readonly apps: Applications;
  private readonly discovery: Discovery;
  private readonly snapshots: Snapshots;

  constructor(locks: Queue, apps: Applications, discovery: Discovery, snapshots: Snapshots) {
    this.locks = locks;
    this.apps = apps;
    this.discovery = discovery;
    this.snapshots = snapshots;
  }

  public async tree(
    params: TreeGetParams,
    context: CaptureContext,
  ): Promise<TreeGetYamlResult | TreeGetTextResult | TreeGetJsonResult> {
    const { rootId, depth } = params;
    const full = params.full === true;
    const format = params.format ?? DEFAULT_TREE_FORMAT;

    return this.withApp(params, context.signal, async (app) => {
      const store = this.snapshots.snapshotStore(app);
      const root = rootId === undefined ? undefined : store.requireRef(app.connection, rootId);
      const snapshot = await this.capture(app, store, context, {
        kind: "tree",
        ...(root !== undefined && { root }),
      });
      const { view: tree, snapshotId, snapshotPath } = snapshot;
      const options = {
        full,
        ...(depth !== undefined && { depth }),
        explicitRoot: rootId !== undefined,
        snapshotPath,
      };
      if (format === "json")
        return { ...serializeTreeJson(snapshotId, tree, options), snapshotPath };
      return {
        snapshotId,
        snapshotPath,
        ...(format === "text"
          ? { text: serializeTreeText(snapshotId, tree, options) }
          : { yaml: serializeTreeYaml(snapshotId, tree, options) }),
        ...(tree.truncated ? { truncated: true } : {}),
      };
    });
  }

  public async find(params: FindParams, context: CaptureContext): Promise<FindResult> {
    if (
      params.text === undefined &&
      params.className === undefined &&
      params.testId === undefined
    ) {
      throw new RpcProtocolError(
        "INVALID_ARGS",
        "find needs at least one of text, --class or --id",
      );
    }
    return this.withApp(params, context.signal, async (app) => {
      const store = this.snapshots.snapshotStore(app);
      const { raw, snapshotId, snapshotPath } = await this.capture(app, store, context, {
        kind: "find",
      });
      return { snapshotId, snapshotPath, matches: findNodes(raw.roots, params) };
    });
  }

  public locate(
    params: LocateParams,
    { signal, timeoutMs }: Pick<RequestContext, "signal" | "timeoutMs">,
  ): Promise<LocateResult> {
    return this.withApp(params, signal, async (app, active) => {
      if (!hasUiMethod(app, SdkModule.UI.LOCATE)) {
        throw new RpcProtocolError("UNSUPPORTED", "SDK with locate support required");
      }
      requireForeground(app);
      const target = this.snapshots.locateTarget(app, params.ref);
      const checkTarget = () => {
        active.throwIfAborted();
        if (!target.isCurrent())
          throw new RpcProtocolError("STALE_REF", "Session changed during locate");
        requireForeground(app);
      };
      const result = await app.connection
        .request(SdkMethod.UI_LOCATE, { localId: target.localId } satisfies UiLocateParams, {
          timeoutMs: Math.max(1, timeoutMs - SDK_TIMEOUT_MARGIN_MS),
          signal: active,
        })
        .finally(checkTarget);
      if (!isUiLocateResult(result))
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid locate response");
      const ios = app.hello.sdk.platform === "ios";
      if (
        result.kind !== "unavailable" &&
        result.kind !== "flutter" &&
        ios !==
          (result.kind === "swiftUI" ||
            result.kind === "interfaceBuilder" ||
            result.kind === "uiKitStack")
      )
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Location does not match SDK platform");
      const location =
        result.kind === "uiKitStack"
          ? await symbolizeCreation(app.pid, result.addresses, active)
          : result;
      checkTarget();
      return { ref: `@${params.ref}`, location };
    });
  }

  private withApp<T>(
    params: { lock?: string; device?: string; app?: string },
    signal: AbortSignal,
    fn: (app: ConnectedApp, active: AbortSignal) => Promise<T>,
  ): Promise<T> {
    return this.locks.enqueueLocked(params, signal, async (deviceId, unlocked) => {
      const active = AbortSignal.any([signal, unlocked]);
      let app: ConnectedApp;
      try {
        app = this.apps.resolveApp(deviceId, params.app);
      } catch (err) {
        if (!(err instanceof RpcProtocolError) || err.code !== "NOT_FOUND") throw err;
        const mismatches = await this.discovery.scanApps(deviceId, active);
        active.throwIfAborted();
        app = this.apps.resolveApp(deviceId, params.app, mismatches);
      }
      if (!hasUiMethod(app, SdkModule.UI.GET_TREE)) {
        throw new RpcProtocolError(
          "UNSUPPORTED",
          `App ${app.appId} does not declare ${SdkMethod.UI_GET_TREE} capability`,
        );
      }
      return fn(app, active);
    });
  }

  private capture(
    app: ConnectedApp,
    store: SnapshotStore,
    { signal, timeoutMs, reply }: CaptureContext,
    query: SnapshotRead,
  ) {
    requireForeground(app);
    return store.refresh(app.connection, signal, Math.max(1, timeoutMs - SDK_TIMEOUT_MARGIN_MS), {
      ...query,
      reply,
      checkForeground: () => requireForeground(app),
    });
  }
}
