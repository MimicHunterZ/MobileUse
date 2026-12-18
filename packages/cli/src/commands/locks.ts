import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import { type CommandArgs, getStringFlag } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export function acquireLock(callDaemon: CallDaemon, { flags, device, timeoutMs }: CommandArgs) {
  const ttl = getStringFlag(flags, "ttl");
  const note = getStringFlag(flags, "note");
  return callDaemon(
    DaemonMethod.LOCK_ACQUIRE,
    {
      ...(device ? { device } : {}),
      ...(ttl ? { ttl } : {}),
      ...(note ? { note } : {}),
    },
    timeoutMs,
  );
}

export function releaseLock(
  callDaemon: CallDaemon,
  { flags, lock, device, timeoutMs }: CommandArgs,
) {
  const force = flags.get("force") === true;
  return callDaemon(
    DaemonMethod.LOCK_RELEASE,
    {
      ...(lock ? { lock } : {}),
      ...(device ? { device } : {}),
      ...(force ? { force: true } : {}),
    },
    timeoutMs,
  );
}

export function listLocks(callDaemon: CallDaemon, { timeoutMs }: CommandArgs) {
  return callDaemon(DaemonMethod.LOCK_LIST, {}, timeoutMs);
}
