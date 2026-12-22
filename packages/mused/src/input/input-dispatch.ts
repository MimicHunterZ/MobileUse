import {
  DEFAULT_INPUT_FORMAT,
  type InputParams,
  type InputResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, type RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "../discovery/device.ts";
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
  ...backends: (InputBackend | undefined)[]
) {
  return (
    params: InputParams,
    timeoutMs: number,
    signal: AbortSignal,
    reply: RpcReplyOptions,
  ): Promise<InputResult> => {
    const { lock, device, deadlineMs } = params;
    return executeInput(locks, { lock, device, deadlineMs }, timeoutMs, signal, (context) =>
      prepareDevice(
        router.route(params, context),
        context,
        backends,
        registry,
        reply,
        params.format ?? DEFAULT_INPUT_FORMAT,
      ),
    );
  };
}

async function prepareDevice(
  { device, plan }: InputRoute,
  context: InputExecutionContext,
  backends: (InputBackend | undefined)[],
  registry: Registry,
  reply: RpcReplyOptions,
  format: NonNullable<InputParams["format"]>,
): Promise<PreparedInput<InputResult>> {
  const { signal } = context;
  const backend = backends.find((candidate) => candidate?.platform === device.platform);
  if (!backend) throw new RpcProtocolError("UNSUPPORTED", `No input backend for ${device.id}`);
  const input = await plan({
    quantize: (point) => backend.quantize(point),
    screen: (app, readRegions, action) => backend.screen(device, app, signal, readRegions, action),
  });
  const submission = await prepareSubmission(backend, device, signal, input);
  const { app } = input;
  if (app)
    submission.afterSend = (receipt) =>
      observeInput(registry, app, context, reply, receipt, format);
  return submission;
}

async function prepareSubmission(
  backend: InputBackend,
  device: DiscoveredDevice,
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
  const { gesture, screen, revalidate, checkBeforeSend, sessionSignal, refs } = input;
  return {
    sessionSignal,
    checkBeforeSend,
    async send(submission) {
      const { point, end } = gesture;
      if (point.x >= screen.width || point.y >= screen.height) {
        throw new RpcProtocolError(
          "INVALID_ARGS",
          `Point outside ${screen.width}x${screen.height} display`,
        );
      }
      const via = await backend.sendGesture(device, gesture, screen, { ...submission, revalidate });
      return { deviceId, via, delivery: "sent", point, ...(end && { end }), ...refs };
    },
  };
}
