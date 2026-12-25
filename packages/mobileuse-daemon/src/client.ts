import { PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";

export { parseDurationMs } from "./duration.ts";
export { ensureMobileUseHome, type MobileUsePaths, resolveMobileUsePaths } from "./paths.ts";

export const MOBILEUSE_DAEMON_VERSION = "0.1.1";

export function getDaemonMetadata(): { version: string; protocol: number } {
  return {
    version: MOBILEUSE_DAEMON_VERSION,
    protocol: PROTOCOL_VERSION,
  };
}
