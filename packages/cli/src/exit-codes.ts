import type { ErrorCode } from "@mimichunterz/mobileuse-protocol";

export const SUCCESS_EXIT_CODE = 0;
export const ERROR_EXIT_CODES = {
  EVAL_FAILED: 1,
  INTERNAL: 1,
  COMPILE_ERROR: 2,
  INVALID_ARGS: 2,
  AMBIGUOUS: 2,
  NOT_FOUND: 3,
  STALE_REF: 3,
  OFFSCREEN: 3,
  NOT_HITTABLE: 3,
  LOCK_REQUIRED: 4,
  DEVICE_BUSY: 4,
  ASSERTION_FAILED: 5,
  UNSUPPORTED: 6,
  PROTOCOL_MISMATCH: 6,
  TIMEOUT: 7,
  APP_NOT_FOREGROUND: 8,
  DISCONNECTED: 8,
  TAP_MISSED: 9,
  NOT_DELIVERED: 9,
} as const satisfies Record<ErrorCode, number>;

export function exitCodeForError(code: ErrorCode): number {
  return ERROR_EXIT_CODES[code];
}
