import { type AppsListParams, DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "../argv.ts";

export function listDevices(rpc: RpcConnection, { timeoutMs }: CommandArgs) {
  return rpc.request(DaemonMethod.DEVICES_LIST, {}, { timeoutMs });
}

export function listApps(rpc: RpcConnection, { device, timeoutMs }: CommandArgs) {
  return rpc.request(
    DaemonMethod.APPS_LIST,
    { ...(device ? { device } : {}) } satisfies AppsListParams,
    { timeoutMs },
  );
}
