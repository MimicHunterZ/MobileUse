import {
  type DeviceKey,
  type EditorInput,
  type InputParams,
  inputReferences,
  isEditorInput,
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
  | { editor: EditorInput; app: ConnectedApp }
  | { key: DeviceKey; app?: ConnectedApp }
  | {
      gesture: PreparedGesture;
      screen: InputScreen;
      revalidate(): Promise<void>;
      app?: ConnectedApp;
      refs: { target?: string; endTarget?: string };
    }
);

export interface InputRoute {
  device: DiscoveredDevice;
  plan(display: InputDisplay): Promise<InputPlan>;
}

export class InputRouter {
  private readonly registry: Pick<Registry, "getDevice" | "resolveApp">;
  private readonly appLink: Pick<AppLink, "scanApps">;
  private readonly resolver: TargetResolver;

  constructor(
    registry: Pick<Registry, "getDevice" | "resolveApp">,
    appLink: Pick<AppLink, "scanApps">,
    resolver: TargetResolver,
  ) {
    this.registry = registry;
    this.appLink = appLink;
    this.resolver = resolver;
  }

  public route(params: InputParams, context: InputExecutionContext): InputRoute {
    const device = this.registry.getDevice(context.deviceId);
    if (device?.state !== "online") {
      throw new RpcProtocolError("DISCONNECTED", `Device ${context.deviceId} is not online`);
    }
    if (device.platform !== "android" && isEditorInput(params))
      throw new RpcProtocolError("UNSUPPORTED", "Editor input requires an Android Debug SDK");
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
    const hasReference = ref !== undefined || endRef !== undefined;
    const verify = (app: ConnectedApp | undefined) => {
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
    };
    if (isEditorInput(params)) {
      const app = await this.bind(params.app, deviceId, signal, check);
      return { app, editor: params, checkBeforeSend: () => verify(app) };
    }
    const app =
      params.app !== undefined || hasReference
        ? await this.bind(params.app, deviceId, signal, check)
        : undefined;
    const checkBeforeSend = () => verify(app);
    const targets =
      app && hasReference
        ? await this.resolver.resolve(
            app,
            {
              ...(ref !== undefined && { ref }),
              ...(endRef !== undefined && { endRef }),
            },
            signal,
            remaining(),
          )
        : undefined;
    check();
    if (params.action === "key") {
      return { checkBeforeSend, key: params.key, ...(app && { app }) };
    }
    const initial = await display.screen(app, hasReference);
    check();
    if (targets) checkScreen(targets.screen, initial);
    const gesture = prepareGesture(params, initial, targets ?? {}, display.quantize);
    check();
    return {
      gesture,
      screen: initial,
      ...(app && { app }),
      checkBeforeSend,
      async revalidate() {
        const current = await display.screen(app, hasReference);
        checkScreen(initial, current);
        checkRegions(initial, current);
        checkBeforeSend();
        remaining();
      },
      refs: {
        ...(ref !== undefined && { target: `@${ref}` }),
        ...(endRef !== undefined && { endTarget: `@${endRef}` }),
      },
    };
  }

  private async bind(
    selector: string | undefined,
    deviceId: string,
    signal: AbortSignal,
    check: () => void,
  ) {
    const mismatches = await this.appLink.scanApps(deviceId, signal);
    check();
    const app = this.registry.resolveApp(deviceId, selector, mismatches);
    requireForeground(app);
    return app;
  }
}
