import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, getStringFlag } from "../argv.ts";
import { callDaemon } from "../call-daemon.ts";

export function acquireLock(rpc: RpcConnection, { flags, device, timeoutMs }: CommandArgs) {
  const ttl = getStringFlag(flags, "ttl");
  const note = getStringFlag(flags, "note");
  return callDaemon(
    rpc,
    DaemonMethod.LOCK_ACQUIRE,
    {
      ...(device ? { device } : {}),
      ...(ttl ? { ttl } : {}),
      ...(note ? { note } : {}),
    },
    timeoutMs,
  );
}

export function releaseLock(rpc: RpcConnection, { flags, lock, device, timeoutMs }: CommandArgs) {
  const force = flags.get("force") === true;
  return callDaemon(
    rpc,
    DaemonMethod.LOCK_RELEASE,
    {
      ...(lock ? { lock } : {}),
      ...(device ? { device } : {}),
      ...(force ? { force: true } : {}),
    },
    timeoutMs,
  );
}

export function listLocks(rpc: RpcConnection, { timeoutMs }: CommandArgs) {
  return callDaemon(rpc, DaemonMethod.LOCK_LIST, {}, timeoutMs);
}
