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

export interface InputRouter {
  device: DiscoveredDevice;
  plan(display: InputDisplay): Promise<InputPlan>;
}

export function routeInput(
  devices: Pick<DeviceDirectory, "getDevice">,
  bind: BindApp,
  params: InputParams,
  context: InputExecutionContext,
): InputRouter {
  const { deviceId, signal, remaining } = context;
  const device = devices.getDevice(deviceId);
  if (device?.state !== "online") {
    throw new RpcProtocolError("DISCONNECTED", `Device ${deviceId} is not online`);
  }

  const plan: InputRouter["plan"] = async (display) => {
    const checkDevice = () => {
      const current = devices.getDevice(deviceId);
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
      const binding = await bind(params, undefined, context, check);
      return { binding, editor: params, checkBeforeSend: () => verify(binding) };
    }
    const refs = inputReferences(params);
    const { ref, endRef } = refs;
    const hasRefs = ref !== undefined || endRef !== undefined;
    const binding =
      params.app !== undefined || hasRefs
        ? await bind(params, hasRefs ? refs : undefined, context, check)
        : undefined;
    const checkBeforeSend = () => verify(binding);
    check();
    if (params.action === "key") return { binding, checkBeforeSend, key: params.key };
    const targets = binding?.targets;
    const screen = () => display.screen(binding?.app, hasRefs);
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
  };

  return { device, plan };
}
