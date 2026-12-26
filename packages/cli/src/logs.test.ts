import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {
  closeSync,
  constants,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  writeSync,
} from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  checkSchema,
  DaemonMethod,
  formatLogCursor,
  type LogEntry,
  type LogsParams,
  LogsParamsSchema,
  type LogsResult,
} from "@mimichunterz/mobileuse-protocol";
import {
  RPC_RECEIPT_MARGIN_MS,
  type RpcConnection,
  RpcProtocolError,
} from "@mimichunterz/mobileuse-rpc";
import { expect, it } from "vitest";
import { commandArgs, parseArgv } from "./argv.ts";
import { parseLogs } from "./commands/logs.ts";
import { runCli } from "./index.ts";
import { hello, listen, type Reply } from "./rpc-fixture.ts";

const app = { source: "app", appId: "demo", sessionId: "session", pid: 20 } as const;
const env = { MOBILEUSE_LOCK: "held", MOBILEUSE_APP: app.appId };
const windowId = "a".repeat(24);
const cursor = (n: number) => formatLogCursor(windowId, 0, n, app.sessionId);
const unboundCursor = (n: number) => formatLogCursor(windowId, 0, n, undefined);

function listenLogs(reply: (params: LogsParams, rpc: RpcConnection) => ReturnType<Reply>) {
  return listen((rpc, { method, params }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    if (method !== DaemonMethod.LOGS || !checkSchema(LogsParamsSchema, params))
      throw new Error("Expected a valid log request");
    return reply(params, rpc);
  });
}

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

it("uses the explicit launch target and reports its PID in CLI and Code Mode", async () => {
  const launched = { appId: "org.example.launch", pid: 75 };
  const { paths } = await listenLogs((params) => {
    expect(params).toEqual({ lock: "held", launch: launched.appId });
    return {
      ...page(0, 0, []),
      launched,
      sources: [
        { source: "system", state: "active", lastSequence: 0 },
        { source: "app", state: "active", lastSequence: 0 },
      ],
      endCursor: unboundCursor(0),
      until: unboundCursor(0),
    };
  });
  for (const args of [
    ["logs", "--launch", launched.appId],
    ["run", "return await mobileuse.logs({launch:'org.example.launch'})"],
  ]) {
    const result = await runCli(args, { paths, env });
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, data: { launched } });
  }
});

it("gives device history the requested timeout in addition to the RPC receipt margin", () => {
  for (const options of [
    ["--scope", "all"],
    ["--scope", "system"],
    ["--clear"],
    ["export", "--scope", "all", "--output", "events.jsonl"],
  ]) {
    const command = commandArgs(parseArgv(["logs", ...options, "--timeout", "200ms"]), {});
    if (command.path !== "logs" && command.path !== "logs export") throw new Error("Expected logs");
    expect(parseLogs(command).timeoutMs).toBe(200 + RPC_RECEIPT_MARGIN_MS);
  }
});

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
    ["logs", "--filter="],
    ["logs", "--launch", app.appId, "--mark"],
    ["logs", "--launch", app.appId, "--clear"],
    ["logs", "--launch", app.appId, "--scope", "all"],
    ["logs", "--launch", app.appId, "--app", "other"],
    ["logs", "--launch", app.appId, "--follow"],
    ["logs", "export", "--launch", app.appId, "--output", "logs"],
    ["logs", "--match-case"],
    ["logs", "--project-apps", "demo"],
    ["logs", "--filter", "level:ERROR", "--mark"],
    ["logs", "--clear", "--filter", "tag:Boot"],
    ["run", "return await mobileuse.logs({ matchCase: true })"],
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
    ["run", "return await mobileuse.logs({ exportAt: 1 })"],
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
  const invalid = {
    paths,
    env: { ...config.env, MOBILEUSE_SYSTEM_LOG_BUFFER: "bad", MOBILEUSE_DEVICE: "other" },
  };
  expect((await runCli(["run", "return await mobileuse.lock()"], invalid)).exitCode).toBe(2);
  const script = await runCli(
    ["run", 'return await mobileuse.lock({ systemLogBuffer: "32KiB" })', "--device", "dev"],
    invalid,
  );
  expect(script.exitCode, script.stdout).toBe(0);
  expect(
    requests
      .filter(({ method }) => method === DaemonMethod.LOCK_ACQUIRE)
      .map(({ params }) => params),
  ).toEqual([
    { logBuffer: "8MiB", systemLogBuffer: "256KiB" },
    { device: "dev", logBuffer: "2MiB", systemLogBuffer: "32KiB" },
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
    if (method !== DaemonMethod.LOGS || !checkSchema(LogsParamsSchema, params))
      throw new Error("Invalid log request");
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
  const { paths, requests } = await listenLogs((params) => {
    return params.continuation
      ? { ...page(1002, 1002, [entry(1002)]), gaps: [gap] }
      : page(1000, 1002, initial);
  });
  const output = join(paths.homeDir, "saved.jsonl");
  const filters = { filter: "age:5m package:mine", projectApps: "demo", matchCase: true };
  const args = [
    "logs",
    "export",
    "--since",
    "5m",
    "--level",
    "warn",
    "--filter",
    filters.filter,
    "--project-apps",
    filters.projectApps,
    "--match-case",
    "--output",
    output,
  ];
  const saved = await runCli(args, { paths, env });
  expect(JSON.parse(saved.stdout)).toMatchObject({
    ok: true,
    command: "logs export",
    data: { output, written: 1001, complete: true, endCursor: cursor(1002), gaps: [gap] },
  });
  const initialRequest = requests[1]?.params;
  if (!checkSchema(LogsParamsSchema, initialRequest)) throw new Error("Expected log export");
  const { exportAt } = initialRequest;
  expect(exportAt).toBeTypeOf("number");
  expect(requests.slice(1).map(({ params }) => params)).toEqual([
    { ...filters, lock: "held", app: "demo", level: "warn", since: "5m", exportAt },
    {
      lock: "held",
      ...filters,
      level: "warn",
      after: cursor(1000),
      until: cursor(1002),
      continuation: true,
      exportAt,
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

it.each([
  ["app", 2, undefined],
  ["app", 5, undefined],
  ["system", 3, undefined],
  ["system", 5, undefined],
  ["system", 5, 5],
  ["system", 5, 4],
] as const)(
  "checks unread %s logs when eviction passes the export end (last %i, filtered through %s)",
  async (source, last, excluded) => {
    const system = (n: number): LogEntry => ({ source: "system", pid: 22, ...record(n) });
    const first = [entry(2), system(3)];
    const next = [4, 6].map(source === "app" ? system : entry);
    const eviction = { source, reason: "evicted", resumeCursor: unboundCursor(7) };
    const history = source === "app" ? [{ ...eviction, resumeCursor: unboundCursor(1) }] : [];
    const sources = (latest: number) => [
      { ...app, state: "active", lastSequence: source === "app" ? latest : 6 },
      { ...app, sessionId: "prior", pid: 21, state: "active", lastSequence: 1 },
      { source: "system", state: "active", lastSequence: source === "system" ? latest : 6 },
    ];
    const { paths } = await listenLogs(({ continuation }) => {
      const end = continuation ? 6 : 3;
      return {
        ...page(end, 6, continuation ? next : first),
        endCursor: unboundCursor(end),
        until: unboundCursor(6),
        sources: sources(continuation ? 8 : last),
        ...(!continuation && excluded && { filteredThrough: { app: 0, system: excluded } }),
        gaps: continuation ? [eviction] : history,
      };
    });
    const output = join(paths.homeDir, "merged.jsonl");
    const result = await runCli(
      ["logs", "export", "--scope", "all", "--level", "warn", "--output", output],
      { paths, env },
    );
    const saved = JSON.parse(result.stdout);
    const complete = last <= (excluded ?? 3);
    if (complete) {
      expect(saved).toMatchObject({
        ok: true,
        data: { complete: true, written: 4, gaps: history, sources: sources(last) },
      });
    } else {
      expect(saved.error).toMatchObject({
        code: "STALE_REF",
        data: { complete: false, written: 2, gaps: [...history, eviction] },
      });
    }
    const expected = complete ? [...first, ...next] : first;
    expect(readFileSync(output, "utf8")).toBe(
      expected.map((row) => `${JSON.stringify(row)}\n`).join(""),
    );
  },
);

it("preserves first-page export eviction details without creating a file", async () => {
  const gap = {
    source: "app",
    sessionId: app.sessionId,
    reason: "evicted",
    resumeCursor: cursor(2),
  };
  const { paths, requests } = await listenLogs(() => {
    throw new RpcProtocolError("STALE_REF", "Logs were evicted during export", {
      gaps: [gap, gap, { ...gap, reason: "invalid", resumeCursor: cursor(3) }],
    });
  });
  const output = join(paths.homeDir, "lost.jsonl");
  const result = await runCli(["logs", "export", "--after", cursor(1), "--output", output], {
    paths,
    env,
  });
  expect(requests.at(-1)?.params).toEqual({
    lock: "held",
    after: cursor(1),
    exportAt: expect.any(Number),
  });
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
    const { paths } = await listenLogs((params) => {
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

const logCommand = [join(import.meta.dirname, "bin.ts"), "logs"];

function logOptions(home: string) {
  return { env: { ...env, MOBILEUSE_HOME: home }, timeout: 5000, killSignal: "SIGKILL" } as const;
}

function launchLogs(home: string, ...args: string[]) {
  return spawn(process.execPath, [...logCommand, ...args], logOptions(home));
}

it("counts the complete JSONL lines on disk when an export is interrupted during writes", async () => {
  const message = "line\n".repeat(1024);
  const entries = Array.from({ length: 1000 }, (_, i) => ({ ...entry(i + 1), message }));
  const { paths } = await listenLogs(async (params, rpc) => {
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

async function followExit(child: ChildProcess) {
  let stderr = "";
  child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
    stderr += chunk;
  });
  const [code, signal] = await once(child, "close");
  expect(stderr).toBe("");
  expect(signal).toBeNull();
  return code;
}

it.each(["pipe closed", "pipe closed on last page", "SIGINT"])(
  "stops a blocked follow stream without reading another page on %s",
  async (mode) => {
    const first = { ...entry(1), message: "x".repeat(4 * 1024 * 1024) };
    const { paths, requests } = await listenLogs((params) => {
      if (params.continuation) throw new Error("Unexpected continuation");
      const result = page(1, 1, [first]);
      if (mode === "pipe closed on last page") {
        result.state = "disconnected";
        result.sources = [{ ...app, state: "disconnected", lastSequence: 1 }];
      }
      return result;
    });
    const child = launchLogs(paths.homeDir, "--follow");
    const closed = followExit(child);
    await once(child.stdout, "readable");
    if (mode === "SIGINT") child.kill("SIGINT");
    else child.stdout.destroy();
    expect(await closed).toBe(8);
    expect(requests.map((req) => req.method)).toEqual([DaemonMethod.CLI_HELLO, DaemonMethod.LOGS]);
  },
  10_000,
);

it.each([
  ["last page", false, 0],
  ["last page", true, 8],
  ["lock expiration", false, 4],
  ["lock expiration", true, 4],
] as const)(
  "finishes a filtered follow on %s with the pipe closed=%s",
  async (ending, closePipe, expected) => {
    const resume = Promise.withResolvers<void>();
    const { paths, requests } = await listenLogs(async ({ continuation }) => {
      if (continuation) {
        await resume.promise;
        if (ending === "lock expiration") throw new RpcProtocolError("LOCK_REQUIRED", "Expired");
      }
      const state = continuation ? "disconnected" : "active";
      return {
        ...page(0, 0, []),
        state,
        sources: [{ source: "system", state, lastSequence: 0 }],
        endCursor: unboundCursor(0),
        until: unboundCursor(0),
      };
    });
    const child = launchLogs(paths.homeDir, "--scope", "all", "--follow", "--filter", "tag:Never");
    const closed = followExit(child);
    const lines = createInterface({ input: child.stdout });
    const output: string[] = [];
    lines.on("line", (line) => output.push(line));
    await once(lines, "line");
    if (closePipe) {
      const closedPipe = once(child.stdout, "close");
      child.stdout.destroy();
      await closedPipe;
    }
    resume.resolve();
    expect(await closed).toBe(expected);
    const pages = output.map((line) => JSON.parse(line));
    expect(pages).toHaveLength(closePipe ? 1 : 2);
    expect(pages[0].data).toMatchObject({ state: "active", entries: [] });
    if (!closePipe)
      expect(pages[1]).toMatchObject(
        ending === "lock expiration"
          ? { error: { code: "LOCK_REQUIRED" } }
          : { data: { state: "disconnected", entries: [] } },
      );
    expect(requests).toHaveLength(3);
  },
  10_000,
);

function parseLogOutput(output: string) {
  return output
    .trimEnd()
    .split("\n")
    .map((line) => JSON.parse(line));
}

it
  .skipIf(process.platform === "win32")
  .each(["SIGINT before output", "SIGINT after a small page", "RPC disconnect"])(
  "handles %s with a full follow pipe",
  async (event) => {
    const pending = Promise.withResolvers<RpcConnection>();
    const { paths } = await listenLogs(async ({ continuation }, rpc) => {
      if (!continuation && event !== "SIGINT before output") return page(1, 1, [entry(1)]);
      pending.resolve(rpc);
      await once(rpc.closedSignal, "abort");
      return null;
    });
    const fifo = join(paths.homeDir, "sink.fifo");
    execFileSync("mkfifo", [fifo]);
    const reader = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
    const writer = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
    try {
      const padding = Buffer.alloc(64 * 1024);
      let queued = 0;
      expect(() => {
        for (;;) queued += writeSync(writer, padding);
      }).toThrow(expect.objectContaining({ code: "EAGAIN" }));
      // Only release the pipe once the CLI has handled the RPC error and scheduled its output.
      const afterCli = "await import(process.argv[1]); process.send('finished')";
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", afterCli, ...logCommand, "--follow", "--wait", "30s"],
        {
          ...logOptions(paths.homeDir),
          stdio: ["ignore", writer, "pipe", "ipc"],
        },
      );
      const closed = followExit(child);
      const rpc = await pending.promise;
      if (event !== "RPC disconnect") {
        child.kill("SIGINT");
        expect(await closed).toBe(8);
        return;
      }
      const finished = once(child, "message");
      rpc.close();
      expect(await Promise.race([finished, closed])).toEqual(["finished", undefined]);
      while (queued > 0)
        queued -= readSync(reader, padding, 0, Math.min(queued, padding.length), null);
      expect(await closed).toBe(8);
      const output = padding.toString("utf8", 0, readSync(reader, padding));
      expect(parseLogOutput(output)).toMatchObject([
        { data: { entries: [entry(1)] } },
        { error: { code: "DISCONNECTED" } },
      ]);
    } finally {
      closeSync(writer);
      closeSync(reader);
    }
  },
  10_000,
);

it.each(["follow", "export"])(
  "cancels a pending %s reader when the CLI receives SIGINT",
  async (mode) => {
    const pending = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const { paths, requests } = await listenLogs(async (params, rpc) => {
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
    const results = parseLogOutput(stdout);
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
