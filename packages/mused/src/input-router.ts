import { isDeepStrictEqual } from "node:util";
import {
  checkSchema,
  type InputErrorData,
  type InputParams,
  type InputResult,
  type Platform,
  type Point,
  type Rect,
  SdkMethod,
  SdkModule,
  type UiPrepareTapParams,
  type UiPrepareTapResult,
  UiPrepareTapResultSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "./adb-backend.ts";
import type { AppLink } from "./app-link.ts";
import type { LockManager } from "./lock-manager.ts";
import type { ConnectedApp, Registry } from "./registry.ts";

export interface InputScreen {
  width: number;
  height: number;
  rotation: number;
  imeRegions?: Rect[];
}

export interface InputBackend {
  readonly platform: Platform;
  screen(
    device: DiscoveredDevice,
    app: ConnectedApp | undefined,
    signal: AbortSignal,
    readKeyboard: boolean,
  ): Promise<InputScreen>;
  tap(
    device: DiscoveredDevice,
    target: Point,
    screen: InputScreen,
    timeoutMs: number,
    onSubmit: () => void,
  ): Promise<InputResult>;
}

export class InputRouter {
  constructor(
    private readonly locks: LockManager,
    private readonly registry: Registry,
    private readonly appLink: AppLink,
    private readonly backend: InputBackend | undefined,
  ) {}

  public async run(
    params: InputParams,
    timeoutMs: number,
    signal: AbortSignal,
  ): Promise<InputResult> {
    const deadline = Math.min(params.deadlineMs, Date.now() + timeoutMs);
    let delivery: InputErrorData["delivery"] = "not_sent";
    const expired = new AbortController();
    const active = AbortSignal.any([signal, expired.signal]);
    const timeout = new RpcProtocolError("TIMEOUT", "Input deadline exceeded");
    const remaining = () => {
      const ms = deadline - Date.now();
      if (ms <= 0) throw timeout;
      return ms;
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      const budget = remaining();
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(timeout);
          expired.abort(timeout);
        }, budget);
      });
      const task = this.locks.enqueueLocked(params, active, async (deviceId, checkActive) => {
        const device = this.registry.getDevice(deviceId);
        if (device?.state !== "online") {
          throw new RpcProtocolError("DISCONNECTED", `Device ${deviceId} is not online`);
        }
        const backend = this.backend;
        if (backend?.platform !== device.platform) {
          throw new RpcProtocolError("UNSUPPORTED", `No input backend for ${deviceId}`);
        }
        const check = () => {
          checkActive();
          const current = this.registry.getDevice(deviceId);
          if (
            current?.state !== "online" ||
            current.platform !== device.platform ||
            current.transportId !== device.transportId
          ) {
            throw new RpcProtocolError("DISCONNECTED", "Device changed during input preparation");
          }
          return remaining();
        };
        const byRef = "ref" in params.target;
        const initial = await backend.screen(device, undefined, active, byRef);
        check();
        const { app, point, binding } = await this.prepare(
          params,
          deviceId,
          initial,
          active,
          check,
        );
        check();
        const current = await backend.screen(device, app, active, byRef);
        if (!isDeepStrictEqual(initial.imeRegions, current.imeRegions)) {
          throw new RpcProtocolError("UNSUPPORTED", "Keyboard moved during tap preparation");
        }
        checkScreen(initial, current);
        if (
          app &&
          (app.connection.isClosed || this.registry.resolveApp(deviceId, params.app) !== app)
        ) {
          throw new RpcProtocolError("DISCONNECTED", "App changed during input preparation");
        }
        if (binding && binding.store.current(binding.connection) !== binding.snapshot) {
          throw new RpcProtocolError("STALE_REF", "Capture changed during input preparation");
        }
        const result = await backend.tap(device, point, current, check(), () => {
          delivery = "unknown";
        });
        if (!binding) return result;
        return { ...result, snapshotId: binding.snapshot.snapshotId, target: `@${binding.ref}` };
      });
      return await Promise.race([task, limit]);
    } catch (error) {
      const cause =
        error instanceof RpcProtocolError
          ? error
          : new RpcProtocolError(
              "INTERNAL",
              error instanceof Error ? error.message : String(error),
            );
      throw new RpcProtocolError(cause.code, cause.message, { ...cause.data, delivery });
    } finally {
      clearTimeout(timer);
    }
  }

  private async prepare(
    { target, app: selector }: InputParams,
    deviceId: string,
    initial: InputScreen,
    signal: AbortSignal,
    check: () => number,
  ) {
    if (selector === undefined && !("ref" in target)) return { point: target };
    await this.appLink.scanApps(deviceId);
    check();
    const app = this.registry.resolveApp(deviceId, selector);
    if (!("ref" in target)) return { app, point: target };

    const store = this.registry.snapshotStore(app);
    const { snapshot, params } = store.tapTarget(app.connection, target.ref);
    const point = await this.locate(app, params, initial, signal, check());
    return {
      app,
      point,
      binding: { store, connection: app.connection, snapshot, ref: target.ref },
    };
  }

  private async locate(
    app: ConnectedApp,
    params: UiPrepareTapParams,
    initial: InputScreen,
    signal: AbortSignal,
    timeoutMs: number,
  ): Promise<Point> {
    const ui = app.hello.modules.find((m) => m.name === SdkModule.UI.NAME);
    if (!ui?.methods.includes(SdkModule.UI.PREPARE_TAP)) {
      throw new RpcProtocolError(
        "UNSUPPORTED",
        `App ${app.appId} does not declare ${SdkMethod.UI_PREPARE_TAP}`,
      );
    }
    if (initial.imeRegions?.length) {
      if (ui.version < 4) {
        throw new RpcProtocolError("UNSUPPORTED", "SDK cannot check input method touch regions");
      }
      params = { ...params, imeRegions: initial.imeRegions };
    }
    const result = await app.connection.request(SdkMethod.UI_PREPARE_TAP, params, {
      signal,
      timeoutMs,
    });
    if (
      !checkSchema<UiPrepareTapResult>(UiPrepareTapResultSchema, result) ||
      result.captureId !== params.captureId ||
      result.localId !== params.localId ||
      result.screen.unit !== "px" ||
      result.point.x < 0 ||
      result.point.y < 0 ||
      result.point.x >= result.screen.width ||
      result.point.y >= result.screen.height
    ) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid tap location from SDK");
    }
    checkScreen(initial, result.screen);
    return result.point;
  }
}

function checkScreen(initial: InputScreen, current: InputScreen): void {
  if (
    initial.rotation !== current.rotation ||
    initial.width !== current.width ||
    initial.height !== current.height
  ) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Display changed during tap preparation. Check coordinates again.",
    );
  }
}
