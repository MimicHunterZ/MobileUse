import { type AppsListParams, DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import type { CommandArgs } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function parseApps({ values: { device } }: CommandArgs<"apps">): AppsListParams {
  return { ...(device !== undefined ? { device } : {}) };
}

export function listDevices(callDaemon: CallDaemon, timeoutMs: number) {
  return callDaemon(DaemonMethod.DEVICES_LIST, {}, timeoutMs);
}

export function listApps(callDaemon: CallDaemon, params: AppsListParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.APPS_LIST, params, timeoutMs);
}
