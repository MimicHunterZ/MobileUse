import {
  type DeviceKey,
  type EditorInput,
  type InputParams,
  inputReferences,
  isEditorInput,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "../discovery/device.ts";
import type { DeviceDirectory } from "../discovery/device-directory.ts";
import type { AppBinding, BindApp } from "./app-input.ts";
import { checkRegions, checkScreen, type InputDisplay, type InputScreen } from "./input-display.ts";
import type { InputExecutionContext } from "./input-execution.ts";
import { type PreparedGesture, prepareGesture } from "./input-gesture.ts";

export type InputPlan = { checkBeforeSend(): void } & (
  | { editor: EditorInput; binding: AppBinding }
  | { key: DeviceKey; binding: AppBinding | undefined }
  | {
      gesture: PreparedGesture;
      screen: InputScreen;
      revalidate(): Promise<void>;
      binding: AppBinding | undefined;
      refs: { target?: string; endTarget?: string };
    }
);

export interface InputRoute {
  device: DiscoveredDevice;
  plan(display: InputDisplay): Promise<InputPlan>;
}

export class InputRouter {
  private readonly devices: Pick<DeviceDirectory, "getDevice">;
  private readonly bind: BindApp;

  constructor(devices: Pick<DeviceDirectory, "getDevice">, bind: BindApp) {
    this.devices = devices;
    this.bind = bind;
  }

  public route(params: InputParams, context: InputExecutionContext): InputRoute {
    const device = this.devices.getDevice(context.deviceId);
    if (device?.state !== "online") {
      throw new RpcProtocolError("DISCONNECTED", `Device ${context.deviceId} is not online`);
    }
    return { device, plan: (display) => this.plan(params, context, device, display) };
  }

  private async plan(
    params: InputParams,
    context: InputExecutionContext,
    device: DiscoveredDevice,
    display: InputDisplay,
  ): Promise<InputPlan> {
    const { deviceId, signal, remaining } = context;
    const checkDevice = () => {
      const current = this.devices.getDevice(deviceId);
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
    const verify = (binding: AppBinding | undefined) => {
      checkDevice();
      binding?.checkSession();
    };
    if (isEditorInput(params)) {
      const binding = await this.bind(params, undefined, context, check);
      return { binding, editor: params, checkBeforeSend: () => verify(binding) };
    }
    const { ref, endRef } = inputReferences(params);
    const refs =
      ref !== undefined || endRef !== undefined
        ? { ...(ref !== undefined && { ref }), ...(endRef !== undefined && { endRef }) }
        : undefined;
    const binding =
      params.app !== undefined || refs ? await this.bind(params, refs, context, check) : undefined;
    const checkBeforeSend = () => verify(binding);
    check();
    if (params.action === "key") return { binding, checkBeforeSend, key: params.key };
    const targets = binding?.targets;
    const screen = () => display.screen(binding?.app, refs !== undefined);
    const initial = await screen();
    check();
    if (targets) checkScreen(targets.screen, initial);
    const gesture = prepareGesture(params, initial, targets ?? {}, display.quantize);
    check();
    return {
      gesture,
      screen: initial,
      binding,
      checkBeforeSend,
      async revalidate() {
        const current = await screen();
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
}
