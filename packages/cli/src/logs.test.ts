import { spawn } from "node:child_process";
import { once } from "node:events";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  checkSchema,
  DaemonMethod,
  formatLogCursor,
  type LogEntry,
  LogsParamsSchema,
  type LogsResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it } from "vitest";
import { runCli } from "./index.ts";
import { hello, listen } from "./rpc-fixture.ts";

const app = { source: "app", appId: "demo", sessionId: "session", pid: 20 } as const;
const env = { MOBILEUSE_LOCK: "held", MOBILEUSE_APP: app.appId };
const windowId = "a".repeat(24);
const cursor = (n: number) => formatLogCursor(windowId, 0, n, app.sessionId);
const systemCursor = (n: number) => formatLogCursor(windowId, 0, n, undefined);

function record(sequence: number) {
  return {
    sequence,
    receivedAt: new Date(0).toISOString(),
    deviceTime: "00:00:00",
    level: "warn",
    nativeLevel: "W",
    tag: "TapCase",
    message: `call ${sequence}\n下一行`,
  } as const;
}

function entry(sequence: number): LogEntry {
  return { ...app, ...record(sequence) };
}

function page(end: number, until: number, entries: LogEntry[]): LogsResult {
  return {
    deviceId: "dev",
    state: "active",
    entries,
    sources: [{ ...app, state: "active", lastSequence: until }],
    endCursor: cursor(end),
    until: cursor(until),
    hasMore: end < until,
    gaps: [],
    unclassified: 0,
  };
}

it("rejects incompatible log selectors and invalid limits before opening a connection", async () => {
  const { paths, requests } = await listen(() => null);
  for (const args of [
    ["lock", "--log-buffer", "1mb"],
    ["lock", "--system-log-buffer", "0B"],
    ["lock", "--log-buffer", "9007199254740992MiB"],
    ["logs", "--scope", "all", "--app", "other"],
    ["logs", "--app=", "--after", cursor(1)],
    ["logs", "export", "--app=", "--scope", "system", "--output", "logs"],
    ["logs", "--export"],
    ["logs", "--level", "WARNING"],
    ["logs", "--text="],
    ["logs", "--since", "yesterday"],
    ["logs", "--wait", "0ms"],
    ["logs", "--wait", "2147483647ms"],
    ["logs", "--mark", "--clear"],
    ["logs", "--mark", "--tag", "T"],
    ["logs", "--clear", "--app", "demo"],
    ["logs", "--clear", "--follow"],
    ["logs", "--clear", "--after", cursor(1)],
    ["logs", "--clear", "--wait", "1s"],
    ["logs", "export", "--output", "logs", "--follow"],
    ["logs", "export", "--clear", "--output", "logs"],
    ["logs", "export", "--since", "3s"],
    ["logs export", "--output", "logs"],
    ["run", "return await mobileuse.logs({ follow: true })"],
    ["run", "return await mobileuse.logs({ export: true })"],
    ["run", "return await mobileuse.logs({ until: 'private' })"],
    ["run", "return await mobileuse.logs({ app: '', scope: 'all' })"],
    ["run", "return await mobileuse.logs({ continuation: true })"],
    ["run", "return await mobileuse.logs({ clear: true, scope: 'all' })"],
  ]) {
    const result = await runCli(args, { paths, env });
    expect(result.exitCode, args.join(" ")).toBe(2);
    expect(JSON.parse(result.stdout).error.code).toBe("INVALID_ARGS");
  }
  expect(requests).toEqual([]);
});

it("passes lock budgets from the environment and explicit CLI or script options", async () => {
  const { paths, requests } = await listen((_, { method }) =>
    method === DaemonMethod.CLI_HELLO
      ? hello
      : { lockId: "held", deviceId: "dev", since: "", expiresIn: "10m", note: "" },
  );
  const config = {
    paths,
    env: { ...env, MOBILEUSE_LOG_BUFFER: "2MiB", MOBILEUSE_SYSTEM_LOG_BUFFER: "256KiB" },
  };
  expect((await runCli(["lock", "--log-buffer", "8MiB"], config)).exitCode).toBe(0);
  expect(
    (await runCli(["run", 'return await mobileuse.lock({ systemLogBuffer: "32KiB" })'], config))
      .exitCode,
  ).toBe(0);
  expect(
    requests
      .filter(({ method }) => method === DaemonMethod.LOCK_ACQUIRE)
      .map(({ params }) => params),
  ).toEqual([
    { logBuffer: "8MiB", systemLogBuffer: "256KiB" },
    { logBuffer: "2MiB", systemLogBuffer: "32KiB" },
  ]);
});

it("keeps operation cursors across compact input, JSON failures, Code Mode and filtered queries", async () => {
  const logs = { cursor: cursor(1), state: "active", warnings: 1, errors: 0 };
  const { paths, requests } = await listen((_, { method, params }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    if (method === DaemonMethod.INPUT) {
      const { key } = params ?? {};
      if (key === "HOME") {
        throw new RpcProtocolError("TIMEOUT", "Interrupted", {
          delivery: "unknown",
          release: "confirmed",
          logs,
        });
      }
      return { deviceId: "dev", via: "adb", key: "ENTER", delivery: "sent", logs };
    }
    if (!checkSchema(LogsParamsSchema, params)) throw new Error("Invalid log request");
    return params.mark ? page(1, 1, []) : page(2, 2, [entry(2)]);
  });
  const options = { paths, env };
  const compact = await runCli(["key", "ENTER"], options);
  expect(compact.stdout).toBe(`key ENTER sent\nlogs: ${JSON.stringify(logs)}\n`);
  const failed = await runCli(["key", "HOME"], options);
  expect(JSON.parse(failed.stdout).error.data).toEqual({
    delivery: "unknown",
    release: "confirmed",
    logs,
  });
  const script = await runCli(
    [
      "run",
      `
    const ready = await mobileuse.logs({ mark: true })
    const sent = await mobileuse.input.key("ENTER")
    const page = await mobileuse.logs({ after: sent.logs.cursor, tag: "TapCase", text: "call", wait: "30s" })
    return { ready: ready.endCursor, logs: sent.logs, page }
  `,
    ],
    options,
  );
  const query = await runCli(
    ["logs", "--after", cursor(1), "--tag", "TapCase", "--text", "call", "--wait", "30s"],
    options,
  );
  expect(JSON.parse(script.stdout).data).toEqual({
    ready: cursor(1),
    logs,
    page: JSON.parse(query.stdout).data,
  });
  const queries = requests.filter(({ method }) => method === DaemonMethod.LOGS);
  expect(queries.map(({ params }) => params)).toEqual([
    { lock: "held", app: "demo", mark: true },
    ...Array(2).fill({ lock: "held", after: cursor(1), tag: "TapCase", text: "call", wait: "30s" }),
  ]);
  expect(queries[2]?.timeoutMs).toBeGreaterThan(30_000);
  expect(readdirSync(paths.homeDir)).toEqual(["daemon.sock"]);
});

it("writes a fixed log range once, with escaped newlines and known gaps across pages", async () => {
  const initial = Array.from({ length: 1000 }, (_, i) => entry(i + 1));
  const gap = {
    source: app.source,
    sessionId: app.sessionId,
    reason: "loss",
    resumeCursor: cursor(1001),
  };
  const { paths, requests } = await listen((_, { method, params }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    if (!checkSchema(LogsParamsSchema, params)) throw new Error("Invalid log request");
    return params.continuation
      ? { ...page(1002, 1002, [entry(1002)]), gaps: [gap] }
      : page(1000, 1002, initial);
  });
  const output = join(paths.homeDir, "saved.jsonl");
  const args = ["logs", "export", "--since", "5m", "--level", "warn", "--output", output];
  const saved = await runCli(args, { paths, env });
  expect(JSON.parse(saved.stdout)).toMatchObject({
    ok: true,
    command: "logs export",
    data: { output, written: 1001, complete: true, endCursor: cursor(1002), gaps: [gap] },
  });
  expect(requests.slice(1).map(({ params }) => params)).toEqual([
    { lock: "held", app: "demo", level: "warn", since: "5m", export: true },
    {
      lock: "held",
      level: "warn",
      after: cursor(1000),
      until: cursor(1002),
      continuation: true,
      export: true,
    },
  ]);
  const again = await runCli(args, { paths, env });
  expect(JSON.parse(again.stdout).error).toMatchObject({
    code: "INVALID_ARGS",
    data: { complete: false, written: 0, output },
  });
  expect(readFileSync(output, "utf8")).toBe(
    [...initial, entry(1002)].map((row) => `${JSON.stringify(row)}\n`).join(""),
  );
});

it.each([2, 4])(
  "checks pending rows per source when system eviction passes the export end (last sequence %i)",
  async (lastSequence) => {
    const first: LogEntry[] = [entry(1), { source: "system", pid: 22, ...record(2) }];
    const next = [entry(3), entry(6)];
    const eviction = { source: "system", reason: "evicted", resumeCursor: systemCursor(7) };
    const { paths } = await listen((_, { method, params }) => {
      if (method === DaemonMethod.CLI_HELLO) return hello;
      if (!checkSchema(LogsParamsSchema, params)) throw new Error("Invalid log request");
      const end = params.continuation ? 6 : 2;
      return {
        ...page(end, 6, params.continuation ? next : first),
        endCursor: systemCursor(end),
        until: systemCursor(6),
        sources: [
          { ...app, state: "active", lastSequence: 6 },
          {
            source: "system",
            state: "active",
            lastSequence: params.continuation ? 8 : lastSequence,
          },
        ],
        gaps: params.continuation ? [eviction] : [],
      };
    });
    const output = join(paths.homeDir, "merged.jsonl");
    const result = await runCli(
      ["logs", "export", "--scope", "all", "--level", "warn", "--output", output],
      { paths, env },
    );
    const saved = JSON.parse(result.stdout);
    if (lastSequence === 2) {
      expect(saved).toMatchObject({ ok: true, data: { complete: true, gaps: [], written: 4 } });
      expect(saved.data.sources[1].lastSequence).toBe(2);
    } else {
      expect(saved.error).toMatchObject({
        code: "STALE_REF",
        data: { complete: false, gaps: [eviction], written: 2 },
      });
    }
    const expected = lastSequence === 2 ? [...first, ...next] : first;
    expect(readFileSync(output, "utf8")).toBe(
      expected.map((row) => `${JSON.stringify(row)}\n`).join(""),
    );
  },
);

it("retains a historical eviction without treating later rows from that session as pending", async () => {
  const prior = { ...app, sessionId: "prior", pid: 21 };
  const history = {
    source: "app",
    sessionId: prior.sessionId,
    reason: "evicted",
    resumeCursor: formatLogCursor(windowId, 0, 3, prior.sessionId),
  };
  const { paths } = await listen((_, { method, params }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    if (!checkSchema(LogsParamsSchema, params)) throw new Error("Invalid log request");
    const end = params.continuation ? 4 : 1;
    const result = page(end, 4, [entry(end)]);
    const lastSequence = params.continuation ? 6 : 3;
    return {
      ...result,
      endCursor: systemCursor(end),
      until: systemCursor(4),
      sources: [
        ...result.sources,
        { ...prior, state: "active", lastSequence },
        { source: "system", state: "starting", lastSequence: 0 },
      ],
      gaps: [
        { ...history, resumeCursor: formatLogCursor(windowId, 0, lastSequence, prior.sessionId) },
      ],
    };
  });
  const output = join(paths.homeDir, "sessions.jsonl");
  const result = await runCli(["logs", "export", "--scope", "all", "--output", output], {
    paths,
    env,
  });
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: true,
    data: { complete: true, written: 2, gaps: [history] },
  });
});

it("preserves first-page export eviction details without creating a file", async () => {
  const gap = {
    source: "app",
    sessionId: app.sessionId,
    reason: "evicted",
    resumeCursor: cursor(2),
  };
  const { paths, requests } = await listen((_, { method }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    throw new RpcProtocolError("STALE_REF", "Logs were evicted during export", {
      gaps: [gap, gap, { ...gap, reason: "invalid", resumeCursor: cursor(3) }],
    });
  });
  const output = join(paths.homeDir, "lost.jsonl");
  const result = await runCli(["logs", "export", "--after", cursor(1), "--output", output], {
    paths,
    env,
  });
  expect(requests.at(-1)?.params).toEqual({ lock: "held", after: cursor(1), export: true });
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: "STALE_REF",
    data: { complete: false, output, written: 0, gaps: [gap] },
  });
  expect(readdirSync(paths.homeDir)).toEqual(["daemon.sock"]);
});

it.each(["expired", "evicted between pages", "evicted during scan", "malformed"] as const)(
  "reports only complete JSONL rows if a later page is %s",
  async (failure) => {
    const history = {
      source: "app",
      sessionId: app.sessionId,
      reason: "unconfirmed",
      resumeCursor: cursor(2),
    };
    const eviction = { ...history, reason: "evicted", resumeCursor: cursor(3) };
    const { paths } = await listen((_, { method, params }) => {
      if (method === DaemonMethod.CLI_HELLO) return hello;
      if (!checkSchema(LogsParamsSchema, params)) throw new Error("Invalid log request");
      if (!params.continuation) return { ...page(2, 4, [entry(1)]), gaps: [history] };
      if (failure === "expired") throw new RpcProtocolError("LOCK_REQUIRED", "Expired");
      if (failure === "evicted during scan")
        throw new RpcProtocolError("STALE_REF", "Logs were evicted during export", {
          gaps: [eviction],
        });
      if (failure === "malformed") return { ...page(4, 4, []), entries: [{ message: "partial" }] };
      return { ...page(4, 4, [entry(4)]), gaps: [eviction] };
    });
    const output = join(paths.homeDir, "partial.jsonl");
    const result = await runCli(["logs", "export", "--output", output], { paths, env });
    const codes = {
      expired: "LOCK_REQUIRED",
      "evicted between pages": "STALE_REF",
      "evicted during scan": "STALE_REF",
      malformed: "PROTOCOL_MISMATCH",
    };
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: codes[failure],
      data: {
        complete: false,
        output,
        written: 1,
        gaps: codes[failure] === "STALE_REF" ? [history, eviction] : [history],
      },
    });
    expect(readFileSync(output, "utf8")).toBe(`${JSON.stringify(entry(1))}\n`);
  },
);

function launchLogs(home: string, ...args: string[]) {
  return spawn(process.execPath, [join(import.meta.dirname, "bin.ts"), "logs", ...args], {
    env: { ...env, MOBILEUSE_HOME: home },
    timeout: 5000,
    killSignal: "SIGKILL",
  });
}

it("counts the complete JSONL lines on disk when an export is interrupted during writes", async () => {
  const message = "line\n".repeat(1024);
  const entries = Array.from({ length: 1000 }, (_, i) => ({ ...entry(i + 1), message }));
  const { paths } = await listen(async (rpc, { method, params }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    if (!checkSchema(LogsParamsSchema, params)) throw new Error("Invalid log request");
    if (!params.continuation) return page(entries.length, entries.length + 1, entries);
    await once(rpc.closedSignal, "abort");
    return null;
  });
  const output = join(paths.homeDir, "interrupted.jsonl");
  const child = launchLogs(paths.homeDir, "export", "--output", output);
  const closed = once(child, "close");
  let stdout = "";
  child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
    stdout += chunk;
  });
  await expect
    .poll(() => statSync(output, { throwIfNoEntry: false })?.size, {
      timeout: 4000,
      interval: 1,
    })
    .toBeGreaterThan(0);
  child.kill("SIGINT");
  const [code] = await closed;
  expect(code).toBe(8);
  const lines = readFileSync(output, "utf8").split("\n");
  expect(lines.pop()).toBe("");
  expect(JSON.parse(stdout).error).toMatchObject({
    code: "DISCONNECTED",
    data: { complete: false, output, written: lines.length },
  });
  expect(lines).toEqual(entries.slice(0, lines.length).map((row) => JSON.stringify(row)));
}, 10_000);

it.each(["pipe closed", "pipe closed on last page", "SIGINT"])(
  "stops a blocked follow stream without reading another page on %s",
  async (mode) => {
    const first = { ...entry(1), message: "x".repeat(4 * 1024 * 1024) };
    const { paths, requests } = await listen((_, { method, params }) => {
      if (method === DaemonMethod.CLI_HELLO) return hello;
      if (!checkSchema(LogsParamsSchema, params) || params.continuation)
        throw new Error("Unexpected continuation");
      const result = page(1, 1, [first]);
      if (mode === "pipe closed on last page") {
        result.state = "disconnected";
        result.sources = [{ ...app, state: "disconnected", lastSequence: 1 }];
      }
      return result;
    });
    const child = launchLogs(paths.homeDir, "--follow");
    const closed = once(child, "close");
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      stderr += chunk;
    });
    await once(child.stdout, "readable");
    if (mode === "SIGINT") child.kill("SIGINT");
    else child.stdout.destroy();
    const [code, signal] = await closed;
    expect(stderr).toBe("");
    expect(signal).toBeNull();
    expect(code).toBe(8);
    expect(requests.map((req) => req.method)).toEqual([DaemonMethod.CLI_HELLO, DaemonMethod.LOGS]);
  },
  10_000,
);

it.each(["follow", "export"])(
  "cancels a pending %s reader when the CLI receives SIGINT",
  async (mode) => {
    const pending = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const { paths, requests } = await listen(async (rpc, { method, params }) => {
      if (method === DaemonMethod.CLI_HELLO) return hello;
      if (!checkSchema(LogsParamsSchema, params)) throw new Error("Invalid log request");
      if (!params.continuation) return page(1, mode === "follow" ? 1 : 2, [entry(1)]);
      pending.resolve();
      await once(rpc.closedSignal, "abort");
      cancelled.resolve();
      return null;
    });
    const output = join(paths.homeDir, "cancelled.jsonl");
    const args = mode === "follow" ? ["--follow"] : ["export", "--output", output];
    const child = launchLogs(paths.homeDir, ...args);
    const closed = once(child, "close");
    let stdout = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    await pending.promise;
    child.kill("SIGINT");
    const [code] = await closed;
    await cancelled.promise;
    expect(code).toBe(8);
    const results = stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(results.at(-1)?.error.code).toBe("DISCONNECTED");
    if (mode === "follow") {
      expect(results[0].data.entries).toEqual([entry(1)]);
      expect(requests.at(-1)?.params).toEqual({
        lock: "held",
        after: cursor(1),
        continuation: true,
        wait: "10s",
      });
    } else {
      expect(results[0].error.data).toEqual({ complete: false, output, written: 1 });
    }
  },
  10_000,
);
