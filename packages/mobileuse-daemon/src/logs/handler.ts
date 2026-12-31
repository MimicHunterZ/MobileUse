import type { LogsParams } from "@mimichunterz/mobileuse-protocol";
import type { DeviceDirectory } from "../discovery/device-directory.ts";
import type { LockManager } from "../lock-manager.ts";
import type { RequestContext } from "../request.ts";
import { deliverLogs } from "./delivery.ts";
import { readLogs } from "./query.ts";

export function handleLogs(
  locks: Pick<LockManager, "authorize">,
  devices: Pick<DeviceDirectory, "resolveSingleDevice">,
  params: LogsParams,
  context: Pick<RequestContext, "signal" | "connection" | "requestId">,
) {
  const { deviceId, unlocked } = locks.authorize(params.lock, params.device);
  const device = devices.resolveSingleDevice(deviceId);
  return readLogs(device, params, context.signal, unlocked, (payload, signal) =>
    deliverLogs(context, payload, signal),
  );
}
