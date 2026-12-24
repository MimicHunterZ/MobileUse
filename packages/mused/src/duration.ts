import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { DURATION_UNITS } from "./duration-units.ts";

const units = [...DURATION_UNITS.keys()].join("|");
const DURATION_RE = new RegExp(`^(\\d+)(${units})$`);

/**
 * Parses durations like "500ms", "5s", "10m", "1h" into milliseconds.
 */
export function parseDurationMs(raw: string, fieldName = "duration"): number {
  const match = DURATION_RE.exec(raw.trim());
  if (!match) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Invalid ${fieldName} "${raw}": expected <number><${units}> (e.g. 500ms, 5s, 10m)`,
    );
  }
  const amount = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new RpcProtocolError("INVALID_ARGS", `${fieldName} must be positive: "${raw}"`);
  }
  const factor = unit && DURATION_UNITS.get(unit);
  if (!factor) throw new RpcProtocolError("INVALID_ARGS", `Unsupported duration unit in "${raw}"`);
  return amount * factor;
}

export function formatRemainingDuration(ms: number): string {
  const clamped = Math.max(0, Math.ceil(ms / 1000));
  if (clamped >= 3600) {
    const h = Math.floor(clamped / 3600);
    const m = Math.floor((clamped % 3600) / 60);
    return m > 0 ? `${h}h${m}m` : `${h}h`;
  }
  if (clamped >= 60) {
    const m = Math.floor(clamped / 60);
    const s = clamped % 60;
    return s > 0 ? `${m}m${s}s` : `${m}m`;
  }
  return `${clamped}s`;
}
