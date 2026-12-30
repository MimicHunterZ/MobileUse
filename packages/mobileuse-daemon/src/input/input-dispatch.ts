import {
  DEFAULT_INPUT_FORMAT,
  type InputParams,
  type InputResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice, DiscoveredDevice, IosDevice } from "../discovery/device.ts";
import type { LockManager } from "../lock-manager.ts";
import type { Registry } from "../session/registry.ts";
import { prepareEditor } from "./editor.ts";
import type { InputBackend } from "./input-backend.ts";
import { executeInput, type InputExecutionContext, type PreparedInput } from "./input-execution.ts";
import type { InputPlan, InputRoute, InputRouter } from "./input-router.ts";
import { observeInput } from "./observe.ts";

export function bindDeviceInput(
  locks: LockManager,
  router: Pick<InputRouter, "route">,
  registry: Registry,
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
      const { device, plan } = router.route(params, context);
      const format = params.format ?? DEFAULT_INPUT_FORMAT;
      return device.platform === "android"
        ? prepareDevice(device, android, plan, context, registry, reply, format)
        : prepareDevice(device, ios, plan, context, registry, reply, format);
    });
  };
}

async function prepareDevice<D extends DiscoveredDevice>(
  device: D,
  backend: InputBackend<NoInfer<D>> | undefined,
  plan: InputRoute["plan"],
  context: InputExecutionContext,
  registry: Registry,
  reply: RpcReplyOptions,
  format: NonNullable<InputParams["format"]>,
): Promise<PreparedInput<InputResult>> {
  const { signal } = context;
  if (!backend || backend.platform !== device.platform)
    throw new RpcProtocolError("UNSUPPORTED", `No input backend for ${device.id}`);
  const input = await plan({
    quantize: (point) => backend.quantize(point),
    screen: (app, readRegions) => backend.screen(device, app, signal, readRegions),
  });
  const submission = await prepareSubmission(backend, device, signal, input);
  const { app } = input;
  if (app)
    submission.afterSend = (receipt) =>
      observeInput(registry, app, context, reply, receipt, format);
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
    if (!backend.verifyFocus)
      throw new RpcProtocolError("UNSUPPORTED", "Cannot verify editor focus");
    const editor = prepareEditor(input.app, input.editor, input.checkBeforeSend);
    await backend.verifyFocus(device, input.app, signal);
    return editor;
  }
  if ("key" in input) {
    if (!backend.prepareKey) throw new RpcProtocolError("UNSUPPORTED", "Device keys unavailable");
    const { key } = input;
    const sendKey = await backend.prepareKey(device, key, input.app, signal);
    // HOME can close the SDK session before the device acknowledges the key.
    return {
      checkBeforeSend: input.checkBeforeSend,
      async send(submission) {
        const via = await sendKey(submission);
        return { deviceId, via, delivery: "sent", key };
      },
    };
  }
  const { gesture, screen, revalidate, checkBeforeSend, app, refs } = input;
  return {
    ...(app && { sessionSignal: app.connection.closedSignal }),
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
