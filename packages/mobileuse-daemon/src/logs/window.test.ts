import { randomUUID } from "node:crypto";
import { duplexPair } from "node:stream";
import { setTimeout as delay, setImmediate as yieldToIO } from "node:timers/promises";
import {
  DaemonMethod,
  DEFAULT_LOG_SCOPE,
  type JsonValue,
  type LogLevel,
  type LogsParams,
  MAX_FRAME_BYTES,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { expect, it } from "vitest";
import { logBudget, unboundApp } from "./buffer.ts";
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
    const { since, waitMs, matches } = validateLogQuery(params, "android");
    const pos = window.parse(params.after ?? cursor);
    const result = await readLogs(window, {
      matches,
      range: {
        scope: params.scope ?? DEFAULT_LOG_SCOPE,
        after: pos.sequence,
        sessionId: pos.sessionId,
        since,
      },
      params,
      requestId: id,
      deadline: Date.now() + 10_000 + waitMs,
      waitMs,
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

it("matches the Android Studio device samples before selecting their process", async () => {
  const { window, read } = setup({});
  window.update(undefined, "starting");
  const deviceTime = String(Date.now() / 1000);
  const sample = [
    ["error", "Login", "timeout"],
    ["error", "Network", "failed 503"],
    ["error", "Login", "cancelled"],
    ["error", "Network", "CANCELLED"],
    ["warn", "Network", "failed 503"],
    ["error", "NetworkSync", "Timeout"],
    ["error", "Cache", "timeout"],
    ["debug", "Login", "timed out"],
    ["error", "login", "TOKEN"],
    ["info", "ParityEnd", "complete"],
  ] as const;
  for (const [i, [level, tag, text]] of sample.entries()) {
    window.append(unboundApp, {
      pid: 30,
      tid: 31,
      uid: 10030,
      appId: "dev.target",
      process: "dev.target:worker",
      tag,
      level,
      nativeLevel: level[0]?.toUpperCase() ?? "",
      deviceTime,
      message: `MUCheck after ${String(i + 1).padStart(2, "0")} ${text}`,
    });
  }
  window.update(undefined, "active");
  const ids = async (filter: string, options?: LogsParams) => {
    const page = await read({ scope: "all", filter, ...options });
    return page.entries.map(({ message }) => Number(message.split(" ")[2]));
  };
  const login = "age:5m & level:ERROR & (tag:Login | tag:Network) & -message:cancelled";
  expect(await ids(login)).toEqual([1, 2, 6, 9]);
  expect(await ids(login, { matchCase: true })).toEqual([1, 2, 4, 6]);
  expect(await ids("tag:Login tag:Network level:ERROR -message:cancelled")).toEqual([1, 2, 6, 9]);
  expect(await ids('tag~:"^(Login|Network)$" level:ERROR -message:cancelled')).toEqual([1, 2, 9]);
  expect(await ids("(tag:Login) tag:Network")).toEqual([1, 2, 3, 4, 5, 6, 8, 9]);
  expect(await ids("level:ERROR is:warn")).toEqual([1, 2, 3, 4, 5, 6, 7, 9]);
  expect(await ids("is:error is:crash")).toEqual([]);
  expect(await ids("is:firebase tag:Cache")).toEqual([7]);
  expect(await ids("-package:mine tag:Cache")).toEqual([7]);
  expect(await ids("tag:Network")).toEqual([2, 4, 5, 6]);
  expect(await ids("tag=:Network")).toEqual([2, 4, 5]);
  expect(await ids("message:timeout")).toEqual([1, 6, 7]);
  expect(await ids("MUCheck timeout")).toEqual([1, 6, 7]);
  expect(await ids('"MUCheck timeout"')).toEqual([]);
  expect(await ids('message:"failed 503" -tag~:Sync$')).toEqual([2, 5]);
  expect(await ids("tag:Cache | tag:Network & is:warn")).toEqual([5, 7]);
  expect(
    await ids("process:worker package=:dev.target line:30-31", { level: "info", text: "complete" }),
  ).toEqual([10]);
  expect(await ids("package:mine tag:Cache", { projectApps: "dev.other,dev.target" })).toEqual([7]);
  expect(await ids("-process:worker")).toEqual([]);
  expect((await read({})).entries).toEqual([]);
  for (const filter of [
    " ",
    "tag:",
    "age:5ms",
    "tag~:[",
    "(level:ERROR",
    "tag:foo |",
    "package:mine",
  ]) {
    await expect(read({ scope: "all", filter })).rejects.toMatchObject({ code: "INVALID_ARGS" });
  }
});

it("keeps historical crashes without a session and uses device time for age", async () => {
  const { window, read } = setup({});
  window.update(undefined, "active");
  const crash = {
    pid: 37,
    process: "pid-37",
    level: "error",
    nativeLevel: "E",
    tag: "AndroidRuntime",
    deviceTime: String(Date.now() / 1000 - 600),
    message:
      "FATAL EXCEPTION: main\nProcess: dev.early, PID: 37\n  at dev.Entry.create(Entry.java:12)\n",
  } as const;
  window.append(unboundApp, crash);
  window.append(unboundApp, {
    ...crash,
    tag: "libc",
    level: "fatal",
    nativeLevel: "F",
    message: "abort",
  });
  const all = (filter: string) =>
    read({ scope: "all", since: "5m", filter, projectApps: "dev.early" });
  expect((await all("is:crash")).entries).toHaveLength(2);
  expect((await all("is:error is:crash")).entries).toMatchObject([crash]);
  expect((await all("is:stacktrace")).entries).toMatchObject([crash]);
  expect((await all("is:crash is:stacktrace")).entries).toHaveLength(2);
  expect((await all("level:ERROR")).entries).toHaveLength(2);
  expect((await all("is:error")).entries).toMatchObject([crash]);
  expect((await all("level:ASSERT")).entries).toMatchObject([{ tag: "libc" }]);
  expect((await all("age:5m")).entries).toEqual([]);
  expect((await all("age:1d package:mine")).entries).toMatchObject([crash]);
  expect((await all("package:dev.early")).entries).toEqual([]);
  const unnamed = await all("package=:pid-37");
  expect(unnamed.entries).toHaveLength(2);
  expect(unnamed.entries[0]).not.toHaveProperty("appId");
  expect((await all("process:pid-37")).entries).toHaveLength(2);
});

it("reports application FIFO eviction and loss without an SDK session", async () => {
  const window = new LogWindow("device", logBudget({ logBuffer: "512B" }));
  window.update(undefined, "active");
  const record = {
    pid: 34,
    tag: "Boot",
    level: "info",
    nativeLevel: "I",
    deviceTime: "100.0",
  } as const;
  for (const length of [180, 180, 512])
    window.append(unboundApp, { ...record, message: "x".repeat(length) });
  const params = { scope: "all" } as const;
  const { matches, since } = validateLogQuery(params, "android");
  const page = await readLogs(window, {
    range: { scope: "all", sessionId: undefined, after: 0, since },
    params,
    matches,
    requestId: id,
    deadline: Date.now(),
    waitMs: 0,
    signal: new AbortController().signal,
  });
  expect(matchesDaemonResult(DaemonMethod.LOGS, params, page)).toBe(true);
  expect(page.entries).toHaveLength(1);
  expect(page.entries[0]).not.toHaveProperty("sessionId");
  expect(page.gaps).toMatchObject([
    { source: "app", reason: "evicted" },
    { source: "app", reason: "loss" },
  ]);
  expect(
    matchesDaemonResult(DaemonMethod.LOGS, params, { ...page, sources: page.sources.slice(0, 1) }),
  ).toBe(false);
});

it("evicts the oldest app logs across sessions without evicting system logs", async () => {
  const { read, log, cursor, window } = setup({ logBuffer: "2KiB", systemLogBuffer: "1KiB" });
  const other = window.cursor(window.tail, b.sessionId);
  log(21, "quiet", "info");
  expect((await read({ after: other })).entries).toMatchObject([{ message: "quiet" }]);
  log(1, "service", "info");
  const quietReceipt = window.checkpoint(b.sessionId);
  for (let i = 0; i < 2000; i++) log(20, `burst ${i}`, "info");
  expect(quietReceipt()).toMatchObject({ errors: 0, warnings: 0 });
  const noisy = await read({ after: cursor });
  expect(noisy.gaps).toMatchObject([{ source: "app", sessionId: a.sessionId, reason: "evicted" }]);
  expect(noisy.entries.at(-1)?.message).toBe("burst 1999");
  const gap = noisy.gaps.at(0);
  if (!gap) throw new Error("Missing eviction position");
  const resume = await read({ after: gap.resumeCursor });
  expect(resume.entries).toEqual(noisy.entries);
  expect(resume.gaps).toEqual([]);
  const quiet = await read({ after: other });
  expect(quiet.entries).toEqual([]);
  expect(quiet.gaps).toMatchObject([{ source: "app", sessionId: b.sessionId, reason: "evicted" }]);
  const params = { scope: "all", after: cursor } as const;
  const all = await read(params);
  expect(all.gaps).toMatchObject([{ source: "app", reason: "evicted" }]);
  expect(all.gaps[0]).not.toHaveProperty("sessionId");
  const valid = (query: LogsParams, result: JsonValue) =>
    matchesDaemonResult(DaemonMethod.LOGS, query, result);
  expect(valid(params, { ...all, gaps: noisy.gaps })).toBe(false);
  expect(valid({ after: cursor }, { ...noisy, gaps: all.gaps })).toBe(false);
  expect(valid({ after: cursor }, { ...noisy, gaps: quiet.gaps })).toBe(false);
  const loss = { ...all, gaps: [{ ...all.gaps[0], reason: "loss" }] };
  expect(valid(params, loss)).toBe(true);
  const bound = all.sources.filter((source) => source.source === "system" || "sessionId" in source);
  expect(valid(params, { ...loss, sources: bound })).toBe(false);
  expect(await read({ scope: "system" })).toMatchObject({
    entries: [{ message: "service" }],
    gaps: [],
  });
  log(20, "大".repeat(900), "info");
  expect(await read({ after: noisy.endCursor })).toMatchObject({
    entries: [],
    gaps: [{ reason: "loss" }],
  });
  expect((await read({ after: quiet.endCursor })).gaps).toEqual([]);
});

it("preserves messages and session identities across repeated partial app evictions", async () => {
  const { window, log, read } = setup({ logBuffer: "92KiB" });
  const other = { ...a, pid: 22, sessionId: "sess_c" };
  window.add(other);
  window.update(other.sessionId, "active");
  const after = window.cursor(window.tail, a.sessionId);
  const sent = [];
  const sizes = [12, 20, 28, 12, 20, 28, 12, 20, 28, 12, 20, 28];
  for (const [index, size] of sizes.entries()) {
    const target = index % 2 ? other : a;
    const message = String(index) + "x".repeat(size * 1024);
    log(target.pid, message, "info");
    sent.push({ sessionId: target.sessionId, message });
    const page = await read({ scope: "all", after });
    expect(page.entries).toMatchObject(sent.slice(-4));
  }
  const large = { sessionId: a.sessionId, message: "大".repeat(24 * 1024) };
  log(a.pid, large.message, "info");
  log(other.pid, "after", "info");
  const page = await read({ scope: "all", after });
  expect(page.entries).toMatchObject([large, { sessionId: other.sessionId, message: "after" }]);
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

it("preserves Android identity failures across history completion and a new cursor", async () => {
  const { window, read } = setup({});
  window.update(undefined, "starting");
  const reason = "Android process names unavailable";
  window.systemCoverage(reason);
  window.update(undefined, "active");
  const after = window.position(undefined).endCursor;
  const current = await read({ scope: "all", after });
  expect(current.sources.filter((source) => !("sessionId" in source))).toMatchObject([
    { source: "system", state: "active", reason },
    { source: "app", state: "active", reason },
  ]);
  expect(current.gaps).toEqual([]);
  window.systemCoverage(undefined);
  const recovered = await read({ scope: "all", after });
  expect(recovered.sources.every((source) => !source.reason)).toBe(true);
  expect(recovered.gaps).toMatchObject([{ reason: "loss", message: reason }]);
});

it("keeps incomplete system coverage visible after a mark until identity checks recover", async () => {
  const { window, cursor, read, log } = setup({});
  const reason = "Missing system service identity";
  window.update(undefined, "starting");
  window.systemCoverage(reason);
  expect(await read({ scope: "system", after: cursor })).toMatchObject({
    state: "starting",
    gaps: [{ source: "system", reason: "loss", message: reason }],
  });
  window.confirmDeviceStream(window.tail);
  const { endCursor: after } = window.position(a.sessionId);
  window.systemCoverage(reason);
  log(1, "verified service", "info");
  log(a.pid, "app", "info");
  const page = await read({ scope: "system", after });
  expect(page).toMatchObject({
    sources: [{ source: "system", state: "active", reason }],
    entries: [{ message: "verified service" }],
    gaps: [],
  });
  window.systemCoverage(undefined);
  const recovered = await read({ scope: "system", after: page.endCursor });
  expect(recovered.sources[0]).not.toHaveProperty("reason");
  expect(recovered.gaps).toMatchObject([{ source: "system", reason: "loss", message: reason }]);
  expect(await read({ after })).toMatchObject({ entries: [{ message: "app" }], gaps: [] });
  window.update(undefined, "disconnected", "Device disconnected");
  window.systemCoverage(reason);
  expect((await read({ scope: "system" })).sources).toMatchObject([
    { state: "disconnected", reason: "Device disconnected" },
  ]);
});

it.each(["initial", "resumed"])(
  "keeps matching arrivals during a blocked %s scan",
  async (phase) => {
    const { window, read, log } = setup({});
    const busy = await window.delivery.reserve(MAX_FRAME_BYTES, new AbortController().signal);
    if (phase === "initial") log(a.pid, "retained", "info");
    const pending = read({ scope: "all", text: "arrived", wait: "50ms" });
    try {
      if (phase === "resumed") {
        await yieldToIO();
        log(a.pid, "unrelated", "info");
        await yieldToIO();
      }
      log(a.pid, "arrived during scan", "info");
      await delay(75);
    } finally {
      busy[Symbol.dispose]();
    }
    expect((await pending).entries).toMatchObject([{ message: "arrived during scan" }]);
  },
);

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

it("does not report a nonmatch evicted after it was scanned while waiting", async () => {
  const { read, cursor, log } = setup({ logBuffer: "1KiB" });
  const body = "x".repeat(600);
  log(a.pid, body, "info");
  const pending = read({ after: cursor, text: "hit", wait: "5s" });
  await yieldToIO();
  const message = `hit${body}`;
  log(a.pid, message, "info");
  expect(await pending).toMatchObject({ entries: [{ message }], gaps: [] });
  expect((await read({ after: cursor })).gaps).toMatchObject([{ reason: "evicted" }]);
});

it("retains the latest unread eviction per source across repeated waits", async () => {
  const { window, read, cursor, log } = setup({ logBuffer: "1KiB", systemLogBuffer: "1KiB" });
  const body = "x".repeat(600);
  log(a.pid, body, "info");
  const appGap = window.cursor(window.tail, undefined);
  log(a.pid, body, "info");
  log(1, body, "info");
  log(1, body, "info");
  const pending = read({ scope: "all", after: cursor, text: "hit", wait: "5s" });
  await yieldToIO();
  log(1, body, "info");
  const systemGap = window.cursor(window.tail, undefined);
  log(1, body, "info");
  log(a.pid, body, "info");
  await yieldToIO();
  log(a.pid, `hit${body}`, "info");
  expect(await pending).toMatchObject({
    entries: [{ pid: a.pid, sequence: window.tail }],
    gaps: [
      { source: "app", reason: "evicted", resumeCursor: appGap },
      { source: "system", reason: "evicted", resumeCursor: systemGap },
    ],
  });
  window.clear();
  expect((await read({ scope: "all", after: window.cursor(0, a.sessionId) })).gaps).toEqual([]);
});

it("uses receive time for --since independently of the device timestamp", async () => {
  const { read, log } = setup({ logBuffer: "1KiB" });
  log(20, "x".repeat(500), "info");
  await delay(20);
  log(20, "after", "info");
  const pending = read({ since: "10ms" });
  log(20, "y".repeat(500), "info");
  expect(await pending).toMatchObject({ entries: [{ message: "after" }], gaps: [] });
  expect((await read({})).gaps).toMatchObject([{ reason: "evicted" }]);
});

it("paginates by serialized RPC size and honors a fixed end on continuation", async () => {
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

it("reports evictions after a scan's upper bound only on the next read", async () => {
  const { window, read, log } = setup({ logBuffer: "1KiB" });
  log(1, "before", "info");
  const until = window.cursor(window.tail, a.sessionId);
  const page = read({ scope: "all" });
  log(a.pid, "x".repeat(600), "info");
  const resumeCursor = window.cursor(window.tail, undefined);
  log(a.pid, "y".repeat(600), "info");
  expect(await page).toMatchObject({ endCursor: until, gaps: [] });
  expect(await read({ scope: "all", after: until })).toMatchObject({
    gaps: [{ source: "app", reason: "evicted", resumeCursor }],
  });
});

it("returns the latest app eviction to resume a stale range without moving its end", async () => {
  const { window, read, log } = setup({ logBuffer: "1KiB" });
  const body = "x".repeat(600);
  log(a.pid, body, "info");
  const receipt = window.checkpoint(a.sessionId);
  const after = window.cursor(window.tail, a.sessionId);
  log(a.pid, body, "info");
  expect(receipt()).toMatchObject({ errors: 0, warnings: 0 });
  const until = window.cursor(window.tail, a.sessionId);
  log(b.pid, body, "info");
  const latest = window.cursor(window.tail, a.sessionId);
  const params = { after, until, continuation: true };
  const pending = read(params);
  log(a.pid, body, "info");
  expect((await pending).gaps).toMatchObject([{ reason: "evicted", resumeCursor: until }]);
  expect(await read(params)).toMatchObject({
    entries: [],
    endCursor: until,
    gaps: [{ source: "app", sessionId: a.sessionId, reason: "evicted", resumeCursor: latest }],
  });
  expect((await read({ ...params, after: until })).gaps).toEqual([]);
  expect(await read({ after: latest })).toMatchObject({ entries: [{ message: body }], gaps: [] });
});

it("separates the shared eviction cursor from the end of a full page", async () => {
  const { window, cursor, read, log } = setup({ logBuffer: "1KiB", systemLogBuffer: "32MiB" });
  log(1, "s".repeat(MAX_FRAME_BYTES - 4096), "info");
  const endCursor = window.cursor(window.tail, a.sessionId);
  log(1, "t".repeat(8192), "info");
  log(a.pid, "x".repeat(600), "info");
  const resumeCursor = window.cursor(window.tail, undefined);
  const params = { scope: "all", after: cursor } as const;
  const pending = read(params);
  log(b.pid, "y".repeat(600), "info");
  const first = await pending;
  expect(first.endCursor).toBe(endCursor);
  expect(first.gaps).toMatchObject([{ source: "app", reason: "evicted", resumeCursor }]);
  const next = await read({ ...params, after: endCursor, until: first.until, continuation: true });
  expect(next.entries.map((e) => e.pid)).toEqual([1]);
  expect(next.gaps).toEqual(first.gaps);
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
  expect(next.gaps).toContainEqual(expect.objectContaining({ source: "app", reason: "evicted" }));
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

it("keeps the export clock and each page's original loss across a burst of oversized entries", async () => {
  const { cursor, read, log } = setup({ logBuffer: "1KiB", systemLogBuffer: "32MiB" });
  const oversized = "x".repeat(2048);
  const body = "a".repeat(1024 * 1024);
  for (let i = 0; i < 100; i++) log(20, oversized, "warn");
  for (let i = 0; i < 18; i++) log(1, body, "info");
  log(20, oversized, "error");
  const params = { scope: "all", after: cursor, exportAt: 1500, filter: "age:1s" } as const;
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

it("only interrupts a filtered export when the unread eviction matches", async () => {
  const { cursor, read, log } = setup({ systemLogBuffer: "1KiB" });
  const params = {
    after: cursor,
    scope: "all",
    exportAt: Date.now(),
    filter: "message:needed",
  } as const;
  log(1, `noise${"x".repeat(550)}`, "info");
  log(a.pid, "needed", "warn");
  const pending = read(params);
  log(1, `needed${"y".repeat(550)}`, "warn");
  const saved = await pending;
  expect(saved.entries).toMatchObject([{ message: "needed", pid: a.pid }]);
  expect(saved.gaps).toEqual([]);
  const missed = read({ ...params, after: saved.endCursor });
  log(1, "z".repeat(550), "warn");
  await expect(missed).rejects.toMatchObject({ code: "STALE_REF" });
});

it("reports an excluded eviction beyond a filtered export page for the next request", async () => {
  const { cursor, window, read, log } = setup({ logBuffer: "32MiB", systemLogBuffer: "1KiB" });
  const body = "x".repeat(9 * 1024 * 1024);
  log(a.pid, body, "error");
  log(a.pid, body, "error");
  log(1, "y".repeat(550), "info");
  const system = window.tail;
  const params = { scope: "all", after: cursor, exportAt: Date.now(), level: "error" } as const;
  const pending = read(params);
  log(1, "z".repeat(550), "info");
  const first = await pending;
  expect(first.hasMore).toBe(true);
  expect(first.filteredThrough).toEqual({ app: 0, system });
  expect(first.gaps).toEqual([]);
  expect(matchesDaemonResult(DaemonMethod.LOGS, { scope: "all" }, first)).toBe(false);
  const next = await read({
    ...params,
    continuation: true,
    until: first.until,
    after: first.endCursor,
  });
  expect(next.entries).toHaveLength(1);
  expect(next.gaps).toMatchObject([{ source: "system", reason: "evicted" }]);
});

it("rejects an export if page metadata displaces an already evicted match", async () => {
  const params = { scope: "all", level: "warn", exportAt: Date.now() } as const;
  function fixture(length: number) {
    const { read, log } = setup({ logBuffer: "16MiB" });
    log(1, "first", "warn");
    log(a.pid, "a".repeat(length), "warn");
    log(1, "b".repeat(4096), "warn");
    log(a.pid, "c".repeat(400), "info");
    return { read, log };
  }
  const sample = await fixture(0).read(params);
  sample.entries.pop();
  const header = Buffer.byteLength(JSON.stringify({ id, result: sample }));
  const { read, log } = fixture(MAX_FRAME_BYTES - header - 4);
  const pending = read(params);
  await yieldToIO();
  log(a.pid, "d".repeat(MAX_FRAME_BYTES - 256), "info");
  await expect(pending).rejects.toMatchObject({
    code: "STALE_REF",
    data: { gaps: [{ source: "app", reason: "evicted" }] },
  });
});

it("ignores other apps' evictions during a single-app export", async () => {
  const { cursor, read, log } = setup({ logBuffer: "2KiB" });
  const body = "x".repeat(600);
  log(b.pid, body, "info");
  log(a.pid, body, "info");
  const pending = read({ after: cursor, exportAt: Date.now() });
  log(b.pid, body, "info");
  expect(await pending).toMatchObject({ entries: [{ pid: a.pid }], gaps: [] });
  const unread = read({ after: cursor, exportAt: Date.now() });
  log(b.pid, body, "info");
  await expect(unread).rejects.toMatchObject({ code: "STALE_REF" });
});

it("only rejects an export continuation if an evicted record was still unread", async () => {
  const { cursor, read, log } = setup({ logBuffer: "32MiB", systemLogBuffer: "10KiB" });
  const params = { scope: "all", after: cursor, exportAt: Date.now() } as const;
  log(a.pid, "x".repeat(MAX_FRAME_BYTES - 4096), "info");
  log(1, "s".repeat(8192), "info");
  log(a.pid, "\n".repeat(6 * 1024 * 1024), "info");
  const { entries, endCursor, until } = await read(params);
  expect(entries).toHaveLength(1);
  const continuation = { ...params, after: endCursor, until, continuation: true };
  const scanned = read(continuation);
  const stillReading = await Promise.race([scanned.then(() => false), yieldToIO(true)]);
  expect(stillReading).toBe(true);
  const filtered = read({ ...continuation, filter: "-message:ssss" });
  const unread = read(continuation);
  log(1, "t".repeat(8192), "info");
  await expect(unread).rejects.toMatchObject({
    code: "STALE_REF",
    data: { gaps: [{ source: "system", reason: "evicted" }] },
  });
  const kept = await filtered;
  expect(kept.entries.map((entry) => entry.pid)).toEqual([a.pid]);
  expect(kept.gaps).toEqual([]);
  const next = await scanned;
  expect(next.entries.map((entry) => entry.pid)).toEqual([1, a.pid]);
  expect(next.gaps).toEqual([]);
  expect(next.endCursor).toBe(until);
});

it("reports unread evictions even during the initial export scan", async () => {
  const { cursor, log, read } = setup({ logBuffer: "16MiB" });
  const body = "a".repeat(1024);
  for (let i = 0; i < 12000; i++) log(20, body, "info");
  const begin = read({ after: cursor, exportAt: Date.now() });
  const burst = "x".repeat(1024 * 1024);
  for (let i = 0; i < 17; i++) log(20, burst, "warn");
  await expect(begin).rejects.toMatchObject({
    code: "STALE_REF",
    data: { gaps: [{ source: "app", reason: "evicted" }] },
  });
  const available = await read({ after: cursor, exportAt: Date.now() });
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
      matches: validateLogQuery({ after: cursor }, "android").matches,
      signal,
      reply,
      params: { after: cursor },
      requestId: request.id,
      deadline: Date.now(),
      waitMs: 0,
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
