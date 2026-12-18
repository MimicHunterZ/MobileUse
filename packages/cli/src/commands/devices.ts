import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import type { CommandArgs } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function listDevices(callDaemon: CallDaemon, { timeoutMs }: CommandArgs) {
  return callDaemon(DaemonMethod.DEVICES_LIST, {}, timeoutMs);
}

export function listApps(callDaemon: CallDaemon, { device, timeoutMs }: CommandArgs) {
  return callDaemon(DaemonMethod.APPS_LIST, { ...(device ? { device } : {}) }, timeoutMs);
}
