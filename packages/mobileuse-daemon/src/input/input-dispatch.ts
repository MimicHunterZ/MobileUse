import {
  DEFAULT_INPUT_FORMAT,
  type InputParams,
  type InputResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import type { AndroidDevice, DiscoveredDevice, IosDevice } from "../discovery/device.ts";
import type { LockManager } from "../lock-manager.ts";
import type { Registry } from "../session/registry.ts";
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
    screen: (app, readRegions, action) => backend.screen(device, app, signal, readRegions, action),
  });
  const submission = await prepareSubmission(backend, device, signal, input);
  const { app } = input;
  if (app) {
    submission.checkpoint = () => context.logs?.checkpoint(app);
    submission.afterSend = (receipt, summarize) =>
      observeInput(registry, app, context, reply, receipt, format, summarize);
  }
  return submission;
}

async function prepareSubmission<D extends DiscoveredDevice>(
  backend: InputBackend<D>,
  device: D,
  signal: AbortSignal,
  input: InputPlan,
): Promise<PreparedInput<InputResult>> {
  const deviceId = device.id;
  if (input.key !== undefined) {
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
    checkBeforeSend,
    async send(submission, onRevalidated) {
      const { point, end } = gesture;
      if (point.x >= screen.width || point.y >= screen.height) {
        throw new RpcProtocolError(
          "INVALID_ARGS",
          `Point outside ${screen.width}x${screen.height} display`,
        );
      }
      const via = await backend.sendGesture(device, gesture, screen, {
        ...submission,
        async revalidate() {
          await revalidate();
          onRevalidated();
        },
      });
      return { deviceId, via, delivery: "sent", point, ...(end && { end }), ...refs };
    },
  };
}
