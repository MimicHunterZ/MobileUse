import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

const DURATION_RE = /^(\d+)(ms|s|m|h)$/;

/**
 * Parses durations like "500ms", "5s", "10m", "1h" into milliseconds.
 */
export function parseDurationMs(raw: string, fieldName = "duration"): number {
  const match = DURATION_RE.exec(raw.trim());
  if (!match) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Invalid ${fieldName} "${raw}": expected <number><ms|s|m|h> (e.g. 500ms, 5s, 10m)`,
    );
  }
  const amount = Number(match[1]);
  const unit = match[2];
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new RpcProtocolError("INVALID_ARGS", `${fieldName} must be positive: "${raw}"`);
  }
  switch (unit) {
    case "ms":
      return amount;
    case "s":
      return amount * 1000;
    case "m":
      return amount * 60_000;
    case "h":
      return amount * 3_600_000;
    default:
      throw new RpcProtocolError("INVALID_ARGS", `Unsupported duration unit in "${raw}"`);
  }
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
