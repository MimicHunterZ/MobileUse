import type { InputParams, InputResult } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice, DiscoveredDevice, IosDevice } from "../discovery/device.ts";
import type { DeviceDirectory } from "../discovery/device-directory.ts";
import type { LockManager } from "../lock-manager.ts";
import type { BindApp } from "./app-input.ts";
import { prepareEditor } from "./editor.ts";
import type { InputBackend } from "./input-backend.ts";
import { executeInput, type PreparedInput } from "./input-execution.ts";
import { type InputPlan, type InputRouter, routeInput } from "./input-router.ts";

export function bindDeviceInput(
  locks: LockManager,
  devices: Pick<DeviceDirectory, "getDevice">,
  bindApp: BindApp,
  android: InputBackend<AndroidDevice> | undefined,
  ios: InputBackend<IosDevice> | undefined,
) {
  return (
    params: InputParams,
    timeoutMs: number,
    signal: AbortSignal,
    reply: RpcReplyOptions,
  ): Promise<InputResult> => {
    return executeInput(locks, params, timeoutMs, signal, (context) => {
      const { device, plan } = routeInput(devices, bindApp, params, context);
      return device.platform === "android"
        ? prepareDevice(device, android, plan, context.signal, reply)
        : prepareDevice(device, ios, plan, context.signal, reply);
    });
  };
}

async function prepareDevice<D extends DiscoveredDevice>(
  device: D,
  backend: InputBackend<NoInfer<D>> | undefined,
  plan: InputRouter["plan"],
  signal: AbortSignal,
  reply: RpcReplyOptions,
): Promise<PreparedInput<InputResult>> {
  if (!backend || backend.platform !== device.platform)
    throw new RpcProtocolError("UNSUPPORTED", `No input backend for ${device.id}`);
  const input = await plan({
    quantize: (point) => backend.quantize(point),
    screen: (app, readRegions) => backend.screen(device, app, signal, readRegions),
  });
  const submission = await prepareSubmission(backend, device, signal, input);
  const { binding } = input;
  if (binding) submission.afterSend = (receipt) => binding.observe(receipt, reply);
  return submission;
}

async function prepareSubmission<D extends DiscoveredDevice>(
  backend: InputBackend<D>,
  device: D,
  signal: AbortSignal,
  input: InputPlan,
): Promise<PreparedInput<InputResult>> {
  const deviceId = device.id;
  if ("editor" in input) {
    const editor = prepareEditor(input.binding.app, input.editor, input.checkBeforeSend);
    await backend.verifyFocus?.(device, input.binding.app, signal);
    return editor;
  }
  if ("key" in input) {
    if (!backend.prepareKey) throw new RpcProtocolError("UNSUPPORTED", "Device keys unavailable");
    const { key } = input;
    const sendKey = await backend.prepareKey(device, key, input.binding?.app, signal);
    // HOME can close the SDK session before the device acknowledges the key.
    return {
      checkBeforeSend: input.checkBeforeSend,
      async send(submission) {
        const via = await sendKey(submission);
        return { deviceId, via, delivery: "sent", key };
      },
    };
  }
  const { gesture, screen, revalidate, checkBeforeSend, binding, refs } = input;
  return {
    ...(binding && { sessionSignal: binding.app.connection.closedSignal }),
    ...(device.platform === "android" &&
      (refs.target || refs.endTarget) && { checkOnDisconnect: checkBeforeSend }),
    checkBeforeSend,
    async send(submission, reject): Promise<InputResult> {
      const options = { ...submission, revalidate, reject };
      if (gesture.action === "gesture") {
        const sent = await backend.sendTracks(device, gesture, screen, options);
        return {
          deviceId,
          ...sent,
          ...refs,
          action: gesture.action,
          delivery: "sent",
          release: "confirmed",
          plannedDurationMs: gesture.plannedDurationMs,
        };
      }
      const { point, end } = gesture;
      if (point.x >= screen.width || point.y >= screen.height) {
        throw new RpcProtocolError(
          "INVALID_ARGS",
          `Point outside ${screen.width}x${screen.height} display`,
        );
      }
      const via = await backend.sendPointGesture(device, gesture, screen, options);
      return { deviceId, via, delivery: "sent", point, ...(end && { end }), ...refs };
    },
  };
}
