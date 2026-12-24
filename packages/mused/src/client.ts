import { PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";

export { parseDurationMs } from "./duration.ts";
export { ensureMuseHome, type MusePaths, resolveMusePaths } from "./paths.ts";

export const MUSED_VERSION = "0.1.1";

export function getDaemonMetadata(): { version: string; protocol: number } {
  return {
    version: MUSED_VERSION,
    protocol: PROTOCOL_VERSION,
  };
}
