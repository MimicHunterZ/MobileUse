import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "../argv.ts";
import { callDaemon } from "../call-daemon.ts";

export function listDevices(rpc: RpcConnection, { timeoutMs }: CommandArgs) {
  return callDaemon(rpc, DaemonMethod.DEVICES_LIST, {}, timeoutMs);
}

export function listApps(rpc: RpcConnection, { device, timeoutMs }: CommandArgs) {
  return callDaemon(rpc, DaemonMethod.APPS_LIST, { ...(device ? { device } : {}) }, timeoutMs);
}
