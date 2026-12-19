import type { InputParams, InputResult } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { DiscoveredDevice } from "../discovery/device.ts";
import type { LockManager } from "../lock-manager.ts";
import type { InputBackend } from "./input-backend.ts";
import { executeInput, type PreparedInput } from "./input-execution.ts";
import type { InputPlan, InputRoute, InputRouter } from "./input-router.ts";

export function bindDeviceInput(
  locks: LockManager,
  router: Pick<InputRouter, "route">,
  ...backends: (InputBackend | undefined)[]
) {
  return (params: InputParams, timeoutMs: number, signal: AbortSignal): Promise<InputResult> => {
    const { lock, device, deadlineMs } = params;
    return executeInput(locks, { lock, device, deadlineMs }, timeoutMs, signal, (context) =>
      prepareDevice(router.route(params, context), context.signal, backends),
    );
  };
}

async function prepareDevice(
  { device, plan }: InputRoute,
  signal: AbortSignal,
  backends: (InputBackend | undefined)[],
): Promise<PreparedInput<InputResult>> {
  const backend = backends.find((candidate) => candidate?.platform === device.platform);
  if (!backend) throw new RpcProtocolError("UNSUPPORTED", `No input backend for ${device.id}`);
  const input = await plan({
    quantize: (point) => backend.quantize(point),
    screen: (app, readRegions, action) => backend.screen(device, app, signal, readRegions, action),
  });
  return prepareSubmission(backend, device, signal, input);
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
