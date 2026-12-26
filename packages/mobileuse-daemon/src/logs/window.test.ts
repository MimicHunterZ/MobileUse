import { randomUUID } from "node:crypto";
import { duplexPair } from "node:stream";
import { setTimeout as delay, setImmediate as yieldToIO } from "node:timers/promises";
import {
  DaemonMethod,
  type LogLevel,
  type LogsParams,
  MAX_FRAME_BYTES,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { expect, it } from "vitest";
import { logBudget } from "./buffer.ts";
import { readLogs, validateLogQuery } from "./query.ts";
import { LogWindow } from "./window.ts";

const a = { appId: "demo", pid: 20, sessionId: "sess_a" };
const b = { appId: "other", pid: 21, sessionId: "sess_b" };
const id = randomUUID();

function setup(budget: Parameters<typeof logBudget>[0]) {
  const window = new LogWindow("device", logBudget(budget));
  for (const target of [a, b]) {
    window.add(target);
    window.update(target.sessionId, "active");
  }
  window.update(undefined, "active");
  const cursor = window.cursor(window.tail, a.sessionId);
  function log(pid: number, message: string, level: LogLevel) {
    const sessionId = window.targets().find((target) => target.pid === pid)?.sessionId;
    window.append(sessionId, {
      pid,
      level,
      nativeLevel: "I",
      deviceTime: "01.000000000",
      tag: "Test",
      message,
    });
  }
  async function query(params: LogsParams, signal: AbortSignal) {
    const { since, waitMs } = validateLogQuery(params);
    const pos = window.parse(params.after ?? cursor);
    const result = await readLogs(window, {
      range: { scope: params.scope ?? "app", after: pos.sequence, sessionId: pos.sessionId, since },
      params,
      requestId: id,
      deadline: Date.now() + waitMs,
      signal,
    });
    expect(matchesDaemonResult(DaemonMethod.LOGS, params, result)).toBe(true);
    return result;
  }
  const read = (params: LogsParams) => query(params, new AbortController().signal);
  return { window, cursor, log, read, query };
}

it("keeps one receive order across selected apps, scopes and repeated filters", async () => {
  const { window, cursor, log, read } = setup({});
  const receipt = window.checkpoint(a.sessionId);
  log(20, "提交\n参数", "warn");
  log(1, "System callback", "error");
  log(21, "Other app", "fatal");
  log(20, "Failure", "error");
  log(20, "Fatal", "fatal");
  expect(receipt()).toEqual({ cursor, state: "active", warnings: 1, errors: 2 });
  const empty = await read({ text: "absent" });
  expect(empty.entries).toEqual([]);
  expect(empty.endCursor).not.toBe(cursor);
  expect((await read({ after: empty.endCursor })).entries).toEqual([]);
  const page = await read({ after: cursor, tag: "Test", text: "参数", level: "warn" });
  expect(page.entries.map((e) => e.message)).toEqual(["提交\n参数"]);
  expect((await read({ level: "error" })).entries.map((e) => e.message)).toEqual([
    "Failure",
    "Fatal",
  ]);
  expect((await read({ scope: "system" })).entries.map((e) => e.message)).toEqual([
    "System callback",
  ]);
  expect((await read({ scope: "all" })).entries.map((e) => e.pid)).toEqual([20, 1, 21, 20, 20]);
  expect(page.endCursor).toBe(empty.endCursor);
  expect(page.gaps).toEqual([]);
});

it("protects the quiet app and system buffers and reports only relevant evictions", async () => {
  const { read, log, cursor, window } = setup({ logBuffer: "2KiB", systemLogBuffer: "1KiB" });
  const other = window.cursor(window.tail, b.sessionId);
  log(21, "quiet", "info");
  log(1, "service", "info");
  for (let i = 0; i < 2000; i++) log(20, `burst ${i}`, "info");
  const noisy = await read({ after: cursor });
  expect(noisy.gaps).toMatchObject([{ source: "app", sessionId: a.sessionId, reason: "evicted" }]);
  expect(noisy.entries.at(-1)?.message).toBe("burst 1999");
  const gap = noisy.gaps.at(0);
  if (!gap) throw new Error("Missing eviction position");
  const resume = await read({ after: gap.resumeCursor });
  expect(resume.entries).toEqual(noisy.entries);
  expect(resume.gaps).toEqual([]);
  expect(await read({ after: other })).toMatchObject({ entries: [{ message: "quiet" }], gaps: [] });
  expect(await read({ scope: "system" })).toMatchObject({
    entries: [{ message: "service" }],
    gaps: [],
  });
  log(20, "大".repeat(900), "info");
  expect(await read({ after: noisy.endCursor })).toMatchObject({
    entries: [],
    gaps: [{ reason: "loss" }],
  });
  expect((await read({ after: other })).gaps).toEqual([]);
});

it("preserves messages and session identities across repeated partial app evictions", async () => {
  const { window, log, read } = setup({ logBuffer: "92KiB" });
  const other = { ...a, pid: 22, sessionId: "sess_c" };
  window.add(other);
  window.update(other.sessionId, "active");
  const after = window.cursor(window.tail, a.sessionId);
  const quiet = { sessionId: b.sessionId, message: "quiet" };
  log(b.pid, quiet.message, "info");
  const sent = [];
  const sizes = [12, 20, 28, 12, 20, 28, 12, 20, 28, 12, 20, 28];
  for (const [index, size] of sizes.entries()) {
    const target = index % 2 ? other : a;
    const message = String(index) + "x".repeat(size * 1024);
    log(target.pid, message, "info");
    sent.push({ sessionId: target.sessionId, message });
    const page = await read({ scope: "all", after });
    expect(page.entries).toMatchObject([quiet, ...sent.slice(-4)]);
  }
  const large = { sessionId: a.sessionId, message: "大".repeat(24 * 1024) };
  log(a.pid, large.message, "info");
  log(other.pid, "after", "info");
  const page = await read({ scope: "all", after });
  expect(page.entries).toMatchObject([
    quiet,
    large,
    { sessionId: other.sessionId, message: "after" },
  ]);
});

it("does not turn missing coverage, a clear or a disconnect into zero errors", async () => {
  const { read, window, log, cursor } = setup({});
  window.update(a.sessionId, "starting");
  const receipt = window.checkpoint(a.sessionId);
  log(20, "old replay", "info");
  window.update(a.sessionId, "active");
  const second = window.checkpoint(a.sessionId);
  log(20, "verified", "info");
  window.update(a.sessionId, "disconnected", "App exited");
  expect(receipt()).not.toHaveProperty("errors");
  expect(second()).toMatchObject({ state: "disconnected", reason: "App exited" });
  expect(await read({ after: cursor })).toMatchObject({
    state: "disconnected",
    entries: [{ message: "verified" }],
    gaps: [{ reason: "unconfirmed" }, { reason: "disconnected" }],
  });
  window.clear();
  expect(second()).toMatchObject({ state: "unavailable" });
  await expect(read({ after: cursor })).rejects.toMatchObject({
    code: "STALE_REF",
    data: { reason: "cleared" },
  });
  await expect(setup({}).read({ after: cursor })).rejects.toMatchObject({
    code: "STALE_REF",
    data: { reason: "lock_changed" },
  });
});

it("isolates waiting readers and advances past nonmatches on timeout", async () => {
  const { window, log, read, query, cursor } = setup({});
  const controller = new AbortController();
  const cancelled = query({ text: "match", wait: "5s" }, controller.signal);
  const pending = read({ text: "match", wait: "5s" });
  controller.abort(new Error("caller left"));
  await expect(cancelled).rejects.toThrow("caller left");
  log(21, "match", "info");
  log(20, "other", "info");
  log(20, "match", "info");
  expect(await pending).toMatchObject({ entries: [{ pid: 20, message: "match" }] });
  const timeout = await read({ text: "absent", wait: "5ms" });
  expect(timeout.entries).toEqual([]);
  expect(timeout.endCursor).not.toBe(cursor);
  const cleared = read({ after: timeout.endCursor, wait: "5s" });
  window.clear();
  await expect(cleared).rejects.toMatchObject({ code: "STALE_REF" });
});

it("uses receive time for --since independently of the device timestamp", async () => {
  const { read, log } = setup({});
  log(20, "before", "info");
  await delay(20);
  log(20, "after", "info");
  const page = await read({ since: "10ms" });
  expect(page.entries.map((e) => e.message)).toEqual(["after"]);
});

it("paginates by serialized RPC size and freezes a multi-page export", async () => {
  const { cursor, read, log } = setup({ logBuffer: "32MiB" });
  const block = "界\n".repeat(256 * 1024);
  for (let i = 0; i < 18; i++) log(i % 2 ? 21 : 20, String(i) + block, "info");
  const first = await read({ scope: "all", after: cursor });
  expect(first.hasMore).toBe(true);
  expect(Buffer.byteLength(JSON.stringify({ id, result: first }))).toBeLessThanOrEqual(
    MAX_FRAME_BYTES,
  );
  log(20, "later", "info");
  const next = await read({
    scope: "all",
    after: first.endCursor,
    until: first.until,
    continuation: true,
  });
  expect(next.hasMore).toBe(false);
  expect(next.endCursor).toBe(first.until);
  const numbers = [...first.entries, ...next.entries].map((e) => Number.parseInt(e.message, 10));
  expect(numbers).toEqual(Array.from({ length: 18 }, (_, i) => i));
  expect((await read({ after: next.endCursor })).entries.map((e) => e.message)).toEqual(["later"]);
});

it("excludes evictions from sessions added after an all-scope page starts", async () => {
  const { window, read, log } = setup({ logBuffer: "1KiB" });
  log(1, "before", "info");
  const page = read({ scope: "all" });
  const c = { appId: "new", pid: 22, sessionId: "sess_c" };
  window.add(c);
  window.update(c.sessionId, "active");
  for (let i = 0; i < 2; i++) log(c.pid, "x".repeat(512), "info");
  const { sources, gaps, endCursor } = await page;
  expect(sources).not.toContainEqual(expect.objectContaining({ sessionId: c.sessionId }));
  expect(gaps).toEqual([]);
  const next = await read({ scope: "all", after: endCursor });
  expect(next.gaps).toContainEqual(
    expect.objectContaining({ sessionId: c.sessionId, reason: "evicted" }),
  );
});

it("retains a page's original loss when later oversized entries arrive during the read", async () => {
  const { window, read, log } = setup({ logBuffer: "1KiB" });
  const oversized = "x".repeat(2048);
  log(1, "before", "info");
  log(a.pid, oversized, "warn");
  log(a.pid, oversized, "warn");
  const until = window.cursor(window.tail, a.sessionId);
  const page = read({ scope: "all" });
  for (let i = 0; i < 8; i++) log(a.pid, oversized, "warn");
  expect(await page).toMatchObject({
    endCursor: until,
    gaps: [{ sessionId: a.sessionId, reason: "loss", resumeCursor: until }],
  });
});

it("locates each page's own loss even after newer losses and a burst of oversized entries", async () => {
  const { cursor, read, log } = setup({ logBuffer: "1KiB", systemLogBuffer: "32MiB" });
  const oversized = "x".repeat(2048);
  const body = "a".repeat(1024 * 1024);
  for (let i = 0; i < 100; i++) log(20, oversized, "warn");
  for (let i = 0; i < 18; i++) log(1, body, "info");
  log(20, oversized, "error");
  const params = { scope: "all", after: cursor, export: true } as const;
  const first = await read(params);
  expect(first.hasMore).toBe(true);
  expect(first.gaps).toMatchObject([{ reason: "loss", sessionId: a.sessionId }]);
  for (let i = 0; i < 100; i++) log(20, oversized, "error");
  log(1, "outside", "info");
  log(20, oversized, "error");
  const next = await read({
    ...params,
    after: first.endCursor,
    until: first.until,
    continuation: true,
  });
  expect(next.gaps).toMatchObject([
    { reason: "loss", sessionId: a.sessionId, resumeCursor: first.until },
  ]);
  expect(first.gaps).not.toEqual(next.gaps);
  expect(first.entries.length + next.entries.length).toBe(18);
  const newer = await read({ scope: "all", after: next.endCursor });
  expect(newer.gaps).toMatchObject([{ reason: "loss" }]);
  expect(newer.gaps).not.toEqual(next.gaps);
});

it("only rejects an export continuation if an evicted record was still unread", async () => {
  const { cursor, read, log } = setup({ logBuffer: "32MiB", systemLogBuffer: "10KiB" });
  const params = { scope: "all", after: cursor, export: true } as const;
  log(a.pid, "x".repeat(MAX_FRAME_BYTES - 4096), "info");
  log(1, "s".repeat(8192), "info");
  log(a.pid, "\n".repeat(6 * 1024 * 1024), "info");
  const { entries, endCursor, until } = await read(params);
  expect(entries).toHaveLength(1);
  const continuation = { ...params, after: endCursor, until, continuation: true };
  const scanned = read(continuation);
  const stillReading = await Promise.race([scanned.then(() => false), yieldToIO(true)]);
  expect(stillReading).toBe(true);
  const unread = read(continuation);
  log(1, "t".repeat(8192), "info");
  await expect(unread).rejects.toMatchObject({
    code: "STALE_REF",
    data: { gaps: [{ source: "system", reason: "evicted" }] },
  });
  const next = await scanned;
  expect(next.entries.map((entry) => entry.pid)).toEqual([1, a.pid]);
  expect(next.gaps).toEqual([]);
  expect(next.endCursor).toBe(until);
});

it("reports unread evictions even during the initial export scan", async () => {
  const { cursor, log, read } = setup({ logBuffer: "16MiB" });
  const body = "a".repeat(1024);
  for (let i = 0; i < 12000; i++) log(20, body, "info");
  const begin = read({ after: cursor, export: true });
  const burst = "x".repeat(1024 * 1024);
  for (let i = 0; i < 17; i++) log(20, burst, "warn");
  await expect(begin).rejects.toMatchObject({
    code: "STALE_REF",
    data: { gaps: [{ source: "app", reason: "evicted" }] },
  });
  const available = await read({ after: cursor, export: true });
  expect(available.gaps).toMatchObject([{ reason: "evicted" }]);
  expect(available.entries.length).toBeGreaterThan(0);
});

it("rejects responses that repeat a prior page or advance across another window", async () => {
  const { cursor, read, log, window } = setup({});
  log(20, "one", "info");
  const first = await read({ after: cursor });
  log(20, "two", "info");
  const params = { after: first.endCursor, continuation: true };
  const second = await read(params);
  const valid = (result: typeof first) => matchesDaemonResult(DaemonMethod.LOGS, params, result);
  expect(valid(second)).toBe(true);
  expect(valid({ ...second, entries: first.entries })).toBe(false);
  expect(valid({ ...second, endCursor: first.endCursor, hasMore: true })).toBe(false);
  expect(valid({ ...second, until: setup({}).cursor, hasMore: true })).toBe(false);
  expect(valid({ ...second, until: window.cursor(window.tail, b.sessionId) })).toBe(false);
});

it("identifies an unreturnable whole record without truncating it or losing its successor", async () => {
  const { log, read, cursor, window } = setup({ logBuffer: "32MiB" });
  log(20, "x".repeat(MAX_FRAME_BYTES), "error");
  const resumeCursor = window.cursor(window.tail, a.sessionId);
  const sequence = window.tail;
  log(20, "next", "warn");
  await expect(read({ after: cursor })).rejects.toMatchObject({
    code: "UNSUPPORTED",
    data: { sequence, resumeCursor },
  });
  expect((await read({ after: resumeCursor })).entries.map((e) => e.message)).toEqual(["next"]);
});

it("waits for a full RPC write before preparing another large page and cancels queued scans", async () => {
  const { window, log, cursor, query, read } = setup({ logBuffer: "16MiB" });
  const large = "a".repeat(1024 * 1024);
  for (let i = 0; i < 10; i++) log(20, large, "info");
  const [stream, peer] = duplexPair();
  const sender = new RpcConnection(peer);
  const client = new RpcConnection(stream);
  sender.onRequest((request, signal, reply) =>
    readLogs(window, {
      signal,
      reply,
      params: { after: cursor },
      requestId: request.id,
      deadline: Date.now(),
      range: {
        scope: "app",
        sessionId: a.sessionId,
        after: window.parse(cursor).sequence,
        since: 0,
      },
    }),
  );
  try {
    peer.cork();
    const pending = client.request(DaemonMethod.LOGS, { after: cursor });
    await expect.poll(() => peer.writableLength).toBeGreaterThan(9 * 1024 * 1024);
    const controller = new AbortController();
    const queued = query({ after: cursor }, controller.signal);
    const continued = read({ after: cursor, text: "none" });
    const tail = window.cursor(window.tail, a.sessionId);
    expect((await read({ after: tail })).entries).toHaveLength(0);
    controller.abort(new Error("reader cancelled"));
    await expect(queued).rejects.toThrow("reader cancelled");
    window.clear();
    await expect(continued).rejects.toMatchObject({
      code: "STALE_REF",
      data: { reason: "cleared" },
    });
    log(20, "fresh", "info");
    peer.uncork();
    await expect(pending).resolves.toMatchObject({ endCursor: tail });
    expect((await read({ after: window.cursor(0, a.sessionId) })).entries).toMatchObject([
      { message: "fresh" },
    ]);
  } finally {
    client.close();
    sender.close();
  }
});
