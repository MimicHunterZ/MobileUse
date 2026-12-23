import {
  DaemonMethod,
  type LockAcquireParams,
  type LockReleaseParams,
} from "@mimichunterz/mobileuse-protocol";
import type { CommandArgs } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function parseAcquireLock({ flags, device }: CommandArgs): LockAcquireParams {
  const ttl = flags.values.ttl;
  const note = flags.values.note;
  return {
    ...(device !== undefined ? { device } : {}),
    ...(ttl !== undefined ? { ttl } : {}),
    ...(note !== undefined ? { note } : {}),
  };
}

export function parseReleaseLock({ flags, lock, device }: CommandArgs): LockReleaseParams {
  const force = flags.booleans.has("force");
  return {
    ...(lock !== undefined ? { lock } : {}),
    ...(device !== undefined ? { device } : {}),
    ...(force ? { force: true } : {}),
  };
}

export function acquireLock(callDaemon: CallDaemon, params: LockAcquireParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.LOCK_ACQUIRE, params, timeoutMs);
}

export function releaseLock(callDaemon: CallDaemon, params: LockReleaseParams, timeoutMs: number) {
  return callDaemon(DaemonMethod.LOCK_RELEASE, params, timeoutMs);
}

export function listLocks(callDaemon: CallDaemon, timeoutMs: number) {
  return callDaemon(DaemonMethod.LOCK_LIST, {}, timeoutMs);
}
