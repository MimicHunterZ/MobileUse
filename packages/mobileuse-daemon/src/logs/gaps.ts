import type { LogGap } from "@mimichunterz/mobileuse-protocol";
import type { LogBuffer } from "./buffer.ts";

type Reason = Exclude<LogGap["reason"], "evicted">;

interface Gap {
  at: number;
  received: number;
  message?: string;
}

// A fixed export end can split a run between retained rows. Keep both endpoints.
function compact(history: Gap[], buffer: LogBuffer) {
  const rows = buffer.sequences();
  let next = rows.next();
  const result: Gap[] = [];
  let start = 0;
  for (const gap of history) {
    while (!next.done && next.value < gap.at) {
      next = rows.next();
      start = result.length;
    }
    if (result.length === start + 2) result[start + 1] = gap;
    else result.push(gap);
  }
  return result;
}

export function mergeGaps(previous: LogGap[], current: LogGap[]) {
  if (!previous.length) return current;
  if (!current.length) return previous;
  const latest = new Map<string, LogGap>();
  for (const gap of [...previous, ...current]) {
    const session = "sessionId" in gap ? gap.sessionId : "";
    latest.set(`${gap.source}:${session}:${gap.reason}`, gap);
  }
  return [...latest.values()];
}

export class LogGaps {
  private readonly byReason = new Map<Reason, Gap[]>();

  hasAfter(sequence: number) {
    for (const history of this.byReason.values()) {
      if ((history.at(-1)?.at ?? 0) > sequence) return true;
    }
    return false;
  }

  snapshot({ after, since }: { after: number; since: number }) {
    const histories = [...this.byReason];
    return function* through(end: number) {
      for (const [reason, history] of histories) {
        const gap = history.findLast((g) => g.at <= end);
        if (gap && gap.at > after && gap.received >= since) yield { ...gap, reason };
      }
    };
  }

  add(reason: Reason, gap: Gap, buffer: LogBuffer) {
    const history = this.byReason.get(reason);
    if (!history) {
      this.byReason.set(reason, [gap]);
      return;
    }
    history.push(gap);
    const maxCompacted = 2 * (buffer.size + 1);
    if (history.length > 2 * maxCompacted) this.byReason.set(reason, compact(history, buffer));
  }

  clear() {
    this.byReason.clear();
  }
}
