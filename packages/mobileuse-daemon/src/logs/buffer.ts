import type { LogEntry } from "@mimichunterz/mobileuse-protocol";

export interface LogBudget {
  app: number;
  system: number;
}

interface Block {
  data: Buffer;
  offset: number;
  live: number;
}

interface Row {
  sequence: number;
  sessionId: string | undefined;
  received: number;
  block: Block;
  offset: number;
  size: number;
  next?: Row;
}

const BLOCK_BYTES = 64 * 1024;

type ReportEviction = (sessionId: string | undefined, sequence: number, received: number) => void;

class LogQueue {
  bytes = 0;
  private block: Block | undefined;
  private spare: Buffer | undefined;
  private head: Row | undefined;
  private tail: Row | undefined;

  append(entry: LogEntry, received: number, json: string, size: number, capacity: number): Row {
    let block = this.block;
    if (!block || block.offset + size > block.data.length) {
      const chunkSize = Math.min(capacity, BLOCK_BYTES);
      const data =
        size > chunkSize
          ? Buffer.allocUnsafeSlow(size)
          : (this.spare ?? Buffer.allocUnsafeSlow(chunkSize));
      if (data === this.spare) this.spare = undefined;
      block = { data, offset: 0, live: 0 };
      this.block = block;
    }
    const row: Row = {
      sequence: entry.sequence,
      sessionId: entry.source === "app" ? entry.sessionId : undefined,
      received,
      block,
      offset: block.offset,
      size,
    };
    block.data.write(json, block.offset, size);
    block.offset += size;
    block.live++;
    this.bytes += size;
    if (this.tail) this.tail.next = row;
    else this.head = row;
    this.tail = row;
    return row;
  }

  remove(): Row {
    const row = this.head;
    if (!row) throw new Error("Empty log queue");
    this.head = row.next;
    delete row.next;
    if (!this.head) this.tail = undefined;
    this.bytes -= row.size;
    const { block } = row;
    if (--block.live === 0) {
      if (block === this.block) block.offset = 0;
      else if (block.data.length === BLOCK_BYTES) this.spare = block.data;
    }
    return row;
  }
}

export class LogBuffer {
  private readonly budget: LogBudget;
  private readonly reportEviction: ReportEviction;
  private readonly apps = new Map<string, LogQueue>();
  private system = new LogQueue();
  private appBytes = 0;
  private readonly ordered = new Map<number, Row>();

  constructor(budget: LogBudget, reportEviction: ReportEviction) {
    this.reportEviction = reportEviction;
    this.budget = budget;
  }

  append(entry: LogEntry, received: number): boolean {
    const json = JSON.stringify(entry);
    const size = Buffer.byteLength(json);
    const capacity = this.budget[entry.source];
    if (size > capacity) return false;

    if (entry.source === "system") {
      const row = this.system.append(entry, received, json, size, capacity);
      this.ordered.set(entry.sequence, row);
      while (this.system.bytes > capacity) this.evict(this.system);
      return true;
    }

    let queue = this.apps.get(entry.appId);
    if (!queue) {
      queue = new LogQueue();
      this.apps.set(entry.appId, queue);
    }
    const row = queue.append(entry, received, json, size, capacity);
    this.ordered.set(entry.sequence, row);
    this.appBytes += size;
    while (this.appBytes > capacity) {
      let largest = queue;
      let appId = entry.appId;
      for (const [id, candidate] of this.apps) {
        if (candidate.bytes > largest.bytes) {
          largest = candidate;
          appId = id;
        }
      }
      this.appBytes -= this.evict(largest);
      if (!largest.bytes) this.apps.delete(appId);
    }
    return true;
  }

  private evict(queue: LogQueue) {
    const row = queue.remove();
    this.ordered.delete(row.sequence);
    this.reportEviction(row.sessionId, row.sequence, row.received);
    return row.size;
  }

  get bytes() {
    return this.appBytes + this.system.bytes;
  }

  get size() {
    return this.ordered.size;
  }

  sequences() {
    return this.ordered.keys();
  }

  private *candidates(after: number, until: number) {
    if (until - after < this.ordered.size) {
      for (let sequence = after + 1; sequence <= until; sequence++)
        yield this.ordered.get(sequence);
      return;
    }
    yield* this.ordered.values();
  }

  *read(after: number, until: number, since: number, sessions: ReadonlySet<string | undefined>) {
    for (const row of this.candidates(after, until)) {
      if (row && row.sequence > until) break;
      if (!row || row.sequence <= after || row.received < since || !sessions.has(row.sessionId)) {
        yield undefined;
        continue;
      }
      const { block, offset, size } = row;
      const entry: LogEntry = JSON.parse(block.data.toString("utf8", offset, offset + size));
      yield { entry, size };
    }
  }

  clear() {
    this.apps.clear();
    this.ordered.clear();
    this.appBytes = 0;
    this.system = new LogQueue();
  }
}
