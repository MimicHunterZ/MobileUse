import type { LogGap } from "@mimichunterz/mobileuse-protocol";
import type { LogBuffer } from "./buffer.ts";

type Reason = LogGap["reason"];

interface Gap {
  at: number;
  received: number;
  message?: string;
}

// A fixed export end can split a run between retained rows. Keep both endpoints.
function compact(history: Gap[], buffer: LogBuffer) {
  const rows = buffer.sequences();
  let next = rows.next();
  const compacted: Gap[] = [];
  let start = 0;
  for (const gap of history) {
    while (!next.done && next.value < gap.at) {
      next = rows.next();
      start = compacted.length;
    }
    if (compacted.length === start + 2) compacted[start + 1] = gap;
    else compacted.push(gap);
  }
  return compacted;
}

export class LogGaps {
  private readonly byReason = new Map<Reason, Gap[]>();

  snapshot() {
    const snapshot = new LogGaps();
    // Active pages can share append-only histories until compaction replaces them.
    for (const [reason, history] of this.byReason) snapshot.byReason.set(reason, history);
    return snapshot;
  }

  refreshEviction(current: LogGaps) {
    const eviction = current.byReason.get("evicted");
    if (eviction) this.byReason.set("evicted", eviction);
  }

  evict(at: number, received: number) {
    this.byReason.set("evicted", [{ at, received }]);
  }

  add(reason: Exclude<Reason, "evicted">, gap: Gap, buffer: LogBuffer) {
    const history = this.byReason.get(reason);
    if (!history) {
      this.byReason.set(reason, [gap]);
      return;
    }
    history.push(gap);
    const maxCompacted = 2 * (buffer.size + 1);
    if (history.length > 2 * maxCompacted) this.byReason.set(reason, compact(history, buffer));
  }

  *between(after: number, until: number, since: number) {
    for (const [reason, history] of this.byReason) {
      const gap = reason === "evicted" ? history.at(-1) : history.findLast((g) => g.at <= until);
      if (gap && gap.at > after && gap.received >= since) yield { ...gap, reason };
    }
  }

  clear() {
    this.byReason.clear();
  }
}
