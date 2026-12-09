import { PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";

export const MUSED_VERSION = "0.1.0";

export function getDaemonMetadata(): { version: string; protocol: number } {
  return {
    version: MUSED_VERSION,
    protocol: PROTOCOL_VERSION,
  };
}
