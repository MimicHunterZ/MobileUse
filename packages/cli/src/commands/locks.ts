import {
  DaemonMethod,
  type LockAcquireParams,
  type LockReleaseParams,
} from "@mimichunterz/mobileuse-protocol";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, getStringFlag } from "../argv.ts";

export function acquireLock(rpc: RpcConnection, { flags, device, timeoutMs }: CommandArgs) {
  const ttl = getStringFlag(flags, "ttl");
  const note = getStringFlag(flags, "note");
  return rpc.request(
    DaemonMethod.LOCK_ACQUIRE,
    {
      ...(device ? { device } : {}),
      ...(ttl ? { ttl } : {}),
      ...(note ? { note } : {}),
    } satisfies LockAcquireParams,
    { timeoutMs },
  );
}

export function releaseLock(rpc: RpcConnection, { flags, lock, device, timeoutMs }: CommandArgs) {
  const force = flags.get("force") === true;
  return rpc.request(
    DaemonMethod.LOCK_RELEASE,
    {
      ...(lock ? { lock } : {}),
      ...(device ? { device } : {}),
      ...(force ? { force: true } : {}),
    } satisfies LockReleaseParams,
    { timeoutMs },
  );
}

export function listLocks(rpc: RpcConnection, { timeoutMs }: CommandArgs) {
  return rpc.request(DaemonMethod.LOCK_LIST, {}, { timeoutMs });
}
