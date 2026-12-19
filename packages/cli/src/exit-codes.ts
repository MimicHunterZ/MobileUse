import type { ErrorCode } from "@mimichunterz/mobileuse-protocol";

export function exitCodeForError(code: ErrorCode | string): number {
  switch (code) {
    case "COMPILE_ERROR":
    case "INVALID_ARGS":
    case "AMBIGUOUS":
      return 2;
    case "NOT_FOUND":
    case "STALE_REF":
    case "OFFSCREEN":
    case "NOT_HITTABLE":
      return 3;
    case "LOCK_REQUIRED":
    case "DEVICE_BUSY":
      return 4;
    case "ASSERTION_FAILED":
      return 5;
    case "UNSUPPORTED":
    case "BUILD_MISMATCH":
    case "PROTOCOL_MISMATCH":
      return 6;
    case "TIMEOUT":
      return 7;
    case "APP_NOT_FOREGROUND":
    case "DISCONNECTED":
      return 8;
    case "TAP_MISSED":
    case "NOT_DELIVERED":
      return 9;
    default:
      return 1;
  }
}
