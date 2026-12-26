import type { LogGap } from "@mimichunterz/mobileuse-protocol";
import type { LogBuffer } from "./buffer.ts";

type Reason = LogGap["reason"];

interface Gap {
  at: number;
  received: number;
  message?: string;
}

// Gaps separated by a retained record can fall on opposite sides of a page.
function compact(history: Gap[], buffer: LogBuffer) {
  const rows = buffer.sequences();
  let next = rows.next();
  let written = 0;
  let previous: number | undefined;
  for (const gap of history) {
    while (!next.done && next.value < gap.at) next = rows.next();
    if (!written || previous !== next.value) written++;
    previous = next.value;
    history[written - 1] = gap;
  }
  history.length = written;
}

export class LogGaps {
  private readonly byReason = new Map<Reason, Gap[]>();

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
    if (history.length > 2 * (buffer.size + 1)) compact(history, buffer);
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
