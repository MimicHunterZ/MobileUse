import {
  type DeviceKey,
  type InputParams,
  inputReferences,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "../discovery/device.ts";
import type { AppLink } from "../session/app-link.ts";
import { type ConnectedApp, type Registry, requireForeground } from "../session/registry.ts";
import { checkRegions, checkScreen, type InputDisplay, type InputScreen } from "./input-display.ts";
import type { InputExecutionContext } from "./input-execution.ts";
import { type PreparedGesture, prepareGesture } from "./input-gesture.ts";
import type { TargetResolver } from "./target-resolver.ts";

export type InputPlan = { checkBeforeSend(): void } & (
  | { key: DeviceKey; gesture?: never; app?: ConnectedApp }
  | {
      key?: never;
      gesture: PreparedGesture;
      screen: InputScreen;
      sessionSignal?: AbortSignal;
      revalidate(): Promise<void>;
      refs: { snapshotId?: string; target?: string; endTarget?: string };
    }
);

export interface InputRoute {
  device: DiscoveredDevice;
  plan(display: InputDisplay): Promise<InputPlan>;
}

export class InputRouter {
  constructor(
    private readonly registry: Pick<Registry, "getDevice" | "resolveApp">,
    private readonly appLink: Pick<AppLink, "scanInputApps">,
    private readonly resolver: TargetResolver,
  ) {}

  public route(params: InputParams, context: InputExecutionContext): InputRoute {
    const device = this.registry.getDevice(context.deviceId);
    if (device?.state !== "online") {
      throw new RpcProtocolError("DISCONNECTED", `Device ${context.deviceId} is not online`);
    }
    return { device, plan: (display) => this.plan(params, context, device, display) };
  }

  private async plan(
    params: InputParams,
    { deviceId, signal, remaining }: InputExecutionContext,
    device: DiscoveredDevice,
    display: InputDisplay,
  ): Promise<InputPlan> {
    const checkDevice = () => {
      const current = this.registry.getDevice(deviceId);
      if (
        current?.state !== "online" ||
        current.platform !== device.platform ||
        current.transportId !== device.transportId
      ) {
        throw new RpcProtocolError("DISCONNECTED", "Device changed during input preparation");
      }
    };
    const check = () => {
      signal.throwIfAborted();
      checkDevice();
      remaining();
    };
    const { ref, endRef } = inputReferences(params);
    const { app, start, end } = await this.bind(params.app, ref, endRef, deviceId, signal, check);
    const hasReference = !!(start || end);
    check();
    const checkBeforeSend = () => {
      checkDevice();
      if (
        app &&
        (app.connection.isClosed || this.registry.resolveApp(deviceId, params.app) !== app)
      ) {
        throw new RpcProtocolError(
          hasReference ? "STALE_REF" : "DISCONNECTED",
          "App changed during input preparation",
        );
      }
      if (app) requireForeground(app);
      if ((start && !start.isCurrent()) || (end && !end.isCurrent())) {
        throw new RpcProtocolError("STALE_REF", "Target expired during input preparation");
      }
    };
    if (params.action === "key") {
      return { checkBeforeSend, key: params.key, app };
    }
    const initial = await display.screen(app, hasReference);
    check();
    if (start) checkScreen(start.screen, initial);
    if (end) checkScreen(end.screen, initial);
    const gesture = prepareGesture(
      params,
      initial,
      { start: start?.geometry, end: end?.geometry },
      display.quantize,
    );
    check();
    const verifyScreen = async () => {
      const current = await display.screen(app, hasReference, gesture.action);
      checkScreen(initial, current);
      checkRegions(initial, current);
      return current;
    };
    const current = await verifyScreen();
    return {
      gesture,
      screen: current,
      sessionSignal: app?.connection.closedSignal,
      checkBeforeSend,
      async revalidate() {
        await verifyScreen();
        checkBeforeSend();
        remaining();
      },
      refs: {
        ...(start && { snapshotId: start.snapshotId, target: `@${ref}` }),
        ...(end && { snapshotId: end.snapshotId, endTarget: `@${endRef}` }),
      },
    };
  }

  private async bind(
    selector: string | undefined,
    ref: number | undefined,
    endRef: number | undefined,
    deviceId: string,
    signal: AbortSignal,
    check: () => void,
  ) {
    if (selector === undefined && ref === undefined && endRef === undefined) return {};
    await this.appLink.scanInputApps(deviceId, signal);
    check();
    const app = this.registry.resolveApp(deviceId, selector);
    requireForeground(app);
    const start = ref === undefined ? undefined : await this.resolver.resolve(app, ref, signal);
    const end = endRef === undefined ? undefined : await this.resolver.resolve(app, endRef, signal);
    return { app, start, end };
  }
}
