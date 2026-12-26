import { randomUUID } from "node:crypto";
import { EventEmitter, on, once } from "node:events";
import { createServer, Socket } from "node:net";
import { duplexPair } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import {
  LOGS_PROBE_SUBSYSTEM,
  LOGS_PROBE_TAG,
  type LogsParams,
  PROTOCOL_VERSION,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { type ConnectedApp, Registry } from "../session/registry.ts";
import { logBudget } from "./buffer.ts";
import { DeviceLogs } from "./device-logs.ts";
import { decodeIos, iosSystemProcess } from "./platform/ios.ts";
import { openLogStream } from "./platform/stream.ts";

const pid = process.pid;
const deviceId = "host";
const appId = "node";

function line(message: string, category: string, processID: number) {
  return `${JSON.stringify({
    eventType: "logEvent",
    timestamp: new Date().toISOString(),
    processImagePath: process.execPath,
    processID,
    category,
    subsystem: LOGS_PROBE_SUBSYSTEM,
    messageType: "Default",
    eventMessage: message,
  })}\n`;
}

function connectApp(registry: Registry, probes: EventEmitter, sessionId: string) {
  const [hostSide, appSide] = duplexPair();
  const sdk = new RpcConnection(appSide);
  onTestFinished(() => sdk.close());
  sdk.onEvent(({ method, params }) => {
    if (method === SdkMethod.LOGS_PROBE && params) {
      const { id } = params;
      probes.emit("probe", id);
    }
  });
  const app: ConnectedApp = {
    deviceId,
    appId,
    pid,
    socketKey: "node",
    sessionId,
    connection: new RpcConnection(hostSide),
    foreground: true,
    hello: {
      protocol: PROTOCOL_VERSION,
      sdk: { platform: "ios", version: "1" },
      device: { model: "Node", osVersion: process.version },
      app: { id: appId, name: appId, version: process.version, pid },
      modules: [],
      foreground: true,
      screen: { width: 375, height: 800, scale: 2, rotation: 0, unit: "pt" },
    },
  };
  registry.updateDevices([
    { id: deviceId, platform: "ios", state: "online", model: "Node", osVersion: process.version },
  ]);
  registry.registerApp(app);
}

const header = "Filtering the log data\n";
async function host(ttlMs: number, mode?: "split") {
  const listener = createServer((socket) => {
    if (!mode) socket.write(header);
  });
  const connections = on(listener, "connection");
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening");
  const address = listener.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port");
  const locks = new LockManager();
  const registry = new Registry(undefined, (id) => locks.deviceDisconnected(id));
  const probes = new EventEmitter();
  const events = on(probes, "probe");
  const connect = (sessionId: string) => connectApp(registry, probes, sessionId);
  connect("sess_host");
  const resolve = async () => registry.resolveApp(deviceId);
  const command = {
    platform: "ios" as const,
    command: process.execPath,
    args: ["-e", `require("node:net").connect(${address.port},"127.0.0.1").pipe(process.stdout)`],
  };
  const logs = new DeviceLogs(
    deviceId,
    "ios",
    logBudget({}),
    (sink) =>
      openLogStream(
        {
          ...command,
          decode: decodeIos,
          async identify(target) {
            process.kill(target.pid, 0);
            return (record) => record.path === process.execPath;
          },
          systemProcess: (record) => iosSystemProcess(record.path),
        },
        sink,
        ...(mode === "split" ? [command] : []),
      ),
    5000,
  );
  const { lockId: lock } = locks.acquire(deviceId, { logs, ttlMs });
  async function source() {
    const socket = (await connections.next()).value?.[0];
    if (!(socket instanceof Socket)) throw new Error("Expected a log stream");
    return socket;
  }
  async function probe() {
    const id = (await events.next()).value?.[0];
    if (typeof id !== "string") throw new Error("Expected a probe ID");
    return id;
  }
  const active = new AbortController().signal;
  function query(params: LogsParams, signal: AbortSignal, timeoutMs: number) {
    const request = { lock, ...params };
    return locks.logs(request).query(request, timeoutMs, signal, randomUUID(), resolve);
  }
  const read = (params: LogsParams) => query(params, active, 5000);
  onTestFinished(async () => {
    await locks.close();
    registry.closeAll();
    await listener[Symbol.asyncDispose]();
  });
  return { connect, locks, lock, probe, read, query, registry, source };
}

it("filters the Xcode console by sender, process, native type and standard stream", async () => {
  const { probe, read, source } = await host(15000);
  const ready = read({ mark: true });
  const pipe = await source();
  pipe.write(line(await probe(), LOGS_PROBE_TAG, pid));
  const { endCursor: after } = await ready;
  const rows = [
    ["Default", "Network", "Checkout", "Request started"],
    ["Info", "Network", "Checkout", "retry 42"],
    ["Error", "Storage", "Database", "retry 43"],
    ["Fault", "Network", "Checkout", "Connection lost"],
    ["Info", "stdout", "libLogRedirect.dylib", "print body"],
    ["Debug", "stderr", "libLogRedirect.dylib", "stderr body"],
    ["Debug", "stdout", "Checkout", "normal log"],
  ] as const;
  for (const [messageType, category, sender, message] of rows) {
    pipe.write(
      `${JSON.stringify({
        ...JSON.parse(line(message, category, pid)),
        subsystem: sender === "libLogRedirect.dylib" ? "com.apple.developer" : "com.example.app",
        senderImagePath: `/path/to/${sender}`,
        threadID: 42,
        messageType,
      })}\n`,
    );
  }
  await read({ after, text: "normal log", wait: "2s" });
  const filtered = async (filter: string, matchCase?: true) =>
    (await read({ after, filter, ...(matchCase && { matchCase }) })).entries.map(
      (entry) => entry.message,
    );
  expect(
    await filtered("subsystem:com.example category: network library:checkout type:notice"),
  ).toEqual(["Request started"]);
  expect(await filtered(`process:node pid:${pid} tid:0x2a message:retry`)).toEqual([
    "retry 42",
    "retry 43",
  ]);
  expect(await filtered("type:error type:fault")).toEqual(["retry 43", "Connection lost"]);
  expect(await filtered("-library:database message~:'retry [0-9]+'")).toEqual(["retry 42"]);
  expect(await filtered('category=:Network "connection lost"')).toEqual(["Connection lost"]);
  expect(await filtered("category:network", true)).toEqual([]);
  expect(await filtered("type:stdio")).toEqual(["print body", "stderr body"]);
  expect(await filtered("type:info")).toEqual(["retry 42"]);
  expect(await filtered("type:debug")).toEqual(["normal log"]);
  expect(await filtered("type:stdio -category:stdout")).toEqual(["stderr body"]);
  expect(await filtered("type:stdio -print")).toEqual(["stderr body"]);
  expect(await filtered('type:stdio -"stderr body"')).toEqual(["print body"]);
  expect(await filtered("pid:0")).toEqual([]);
  await expect(read({ after, filter: "type:bad" })).rejects.toMatchObject({ code: "INVALID_ARGS" });
  await expect(read({ after, filter: "category:net", projectApps: "demo" })).rejects.toMatchObject({
    code: "INVALID_ARGS",
  });
});

it("confirms only the current process marker, shares attempts and isolates cancellation", async () => {
  const { probe, read, query, source } = await host(15000);
  const controller = new AbortController();
  const cancelled = query({ mark: true }, controller.signal, 5000);
  const waiting = read({ mark: true });
  const pipe = await source();
  const expired = await probe();
  controller.abort(new Error("caller left"));
  await expect(cancelled).rejects.toThrow("caller left");
  const next = await probe();
  expect(next).not.toBe(expired);
  pipe.write(
    line(next, LOGS_PROBE_TAG, pid + 1) +
      line(expired, LOGS_PROBE_TAG, pid) +
      line("replayed", "Business", pid),
  );
  const current = await probe();
  expect(current).not.toBe(next);
  pipe.write(line(current, LOGS_PROBE_TAG, pid));
  const mark = await waiting;
  expect(mark.state).toBe("active");
  const after = mark.endCursor;
  pipe.write(
    line(current, LOGS_PROBE_TAG, pid) +
      line(expired, LOGS_PROBE_TAG, pid) +
      line(current, "Business", pid),
  );
  expect(await read({ after, wait: "2s" })).toMatchObject({
    entries: [{ tag: "Business", message: current }],
    gaps: [],
  });
  expect((await read({ scope: "all" })).entries.map((entry) => entry.message)).toEqual([
    "replayed",
    current,
  ]);
});

it("keeps collecting for a selected app when the initial mark is cancelled", async () => {
  const { lock, locks, probe, query, read, registry, source } = await host(15000);
  const controller = new AbortController();
  const mark = query({ mark: true }, controller.signal, 5000);
  const pipe = await source();
  const marker = await probe();
  locks.logs({ lock }).select(registry.resolveApp(deviceId));
  controller.abort(new Error("caller left"));
  await expect(mark).rejects.toThrow("caller left");
  pipe.write(line(marker, LOGS_PROBE_TAG, pid) + line("action", "Business", pid));
  expect(await read({ wait: "2s" })).toMatchObject({
    state: "active",
    entries: [{ tag: "Business", message: "action" }],
  });
});

it("waits for both simulator streams even when system events arrive immediately", async () => {
  const { read, source } = await host(15000, "split");
  const page = read({ scope: "all" });
  const system = await source();
  const app = await source();
  system.write(
    line("service", "Boot", pid + 1).replace(process.execPath, "/usr/libexec/runningboardd"),
  );
  const early = await Promise.race([page, delay(1200)]);
  app.write(header);
  expect(early).toBeUndefined();
  expect(await page).toMatchObject({
    state: "active",
    sources: [
      { source: "system", state: "active" },
      { source: "app", state: "active" },
    ],
    entries: [{ source: "system", message: "service" }],
  });
});

it("starts the iOS console before an app connects and keeps startup records outside its session", async () => {
  const { read, probe, source } = await host(15000);
  const first = read({ scope: "all", text: "startup", wait: "1s" });
  const pipe = await source();
  pipe.write(line("startup", "Boot", pid));
  expect(await first).toMatchObject({
    state: "active",
    entries: [{ source: "app", pid, message: "startup" }],
  });
  const ready = read({ mark: true });
  pipe.write(line(await probe(), LOGS_PROBE_TAG, pid) + line("selected", "Boot", pid));
  await ready;
  const app = await read({ tag: "Boot", wait: "1s" });
  expect(app.entries).toMatchObject([{ message: "selected", sessionId: "sess_host" }]);
  const combined = await read({ scope: "all", filter: "category:Boot" });
  expect(combined.entries.map((entry) => entry.message)).toEqual(["startup", "selected"]);
  expect(combined.entries[0]).not.toHaveProperty("sessionId");
});

it("ends system and combined log waits before the first device record when the device disconnects", async () => {
  const { connect, lock, locks, probe, read, registry, source } = await host(15000);
  const waiting = Promise.all([
    read({ scope: "all", wait: "2s" }),
    read({ scope: "system", wait: "2s" }),
  ]);
  await source();
  registry.updateDevices([]);
  const [device, system] = await waiting;
  expect(device.sources).toHaveLength(2);
  expect(system.sources).toHaveLength(1);
  for (const result of [device, system]) {
    expect(result.sources[0]).toMatchObject({
      source: "system",
      state: "disconnected",
      reason: "Device disconnected",
    });
    expect(result).toMatchObject({
      state: "disconnected",
      gaps: [{ reason: "disconnected", message: "Device disconnected" }],
      entries: [],
    });
  }
  connect("sess_reconnected");
  locks.logs({ lock }).select(registry.resolveApp(deviceId));
  const pipe = await source();
  pipe.write(line(await probe(), LOGS_PROBE_TAG, pid) + line("resumed", "Business", pid));
  expect(await read({ scope: "all", wait: "2s" })).toMatchObject({
    state: "active",
    entries: [{ message: "resumed", sessionId: "sess_reconnected" }],
  });
});

it("distinguishes the app marker from system evidence and preserves history across device loss", async () => {
  const { probe, read, registry, source } = await host(15000);
  const waiting = read({ mark: true });
  const pipe = await source();
  const marker = await probe();
  const system = `${JSON.stringify({
    eventType: "logEvent",
    timestamp: new Date().toISOString(),
    processImagePath: "/usr/libexec/runningboardd",
    processID: pid + 1,
    messageType: "Info",
    eventMessage: "service",
  })}\n`;
  pipe.write(line(marker, LOGS_PROBE_TAG, pid));
  const { endCursor: after } = await waiting;
  expect(await read({ scope: "all" })).toMatchObject({
    state: "active",
    entries: [],
    sources: [
      { source: "system", state: "starting" },
      { source: "app", state: "active" },
      { source: "app", state: "active", sessionId: "sess_host" },
    ],
  });
  pipe.write(line("action", "Business", pid) + system);
  expect(await read({ scope: "system", after, wait: "2s" })).toMatchObject({
    state: "active",
    entries: [{ message: "service" }],
    gaps: [],
  });
  const blocked = read({ after, text: "not here", wait: "4s" });
  registry.updateDevices([]);
  await expect(blocked).resolves.toMatchObject({
    state: "disconnected",
    sources: [{ reason: "Device disconnected" }],
    gaps: [{ reason: "disconnected", message: "Device disconnected" }],
  });
  const retained = await read({ after, scope: "all", continuation: true });
  expect(retained.entries.map((row) => row.message)).toEqual(["action", "service"]);
});

it("reprobes after stream exit, ignores the old marker and reads either side of the interruption", async () => {
  const { probe, read, source } = await host(15000);
  const first = read({ mark: true });
  const original = await source();
  const marker = await probe();
  original.write(line(marker, LOGS_PROBE_TAG, pid));
  const after = (await first).endCursor;
  original.write(line("first", "UI", pid));
  const page = await read({ after, wait: "2s" });
  const interrupted = read({ after: page.endCursor, wait: "4s" });
  original.end();
  expect(await interrupted).toMatchObject({ state: "unavailable", entries: [] });
  const second = read({ mark: true });
  const replacement = await source();
  replacement.write(line(marker, LOGS_PROBE_TAG, pid) + line("old", "UI", pid));
  const fresh = await probe();
  expect(fresh).not.toBe(marker);
  replacement.write(line(fresh, LOGS_PROBE_TAG, pid));
  const resume = await second;
  replacement.write(line("second", "UI", pid));
  expect(await read({ after: resume.endCursor, wait: "2s" })).toMatchObject({
    gaps: [],
    entries: [{ message: "second" }],
  });
  const all = await read({ after });
  expect(all.entries.map((entry) => entry.message)).toEqual(["first", "second"]);
  expect(all.gaps).toMatchObject([{ reason: "unconfirmed" }]);
});

it("expires an idle lock while a continuation waits without cancelling a running device operation", async () => {
  const { probe, read, source, lock, locks } = await host(1200);
  const first = read({ mark: true });
  const pipe = await source();
  pipe.resume();
  const closed = once(pipe, "close");
  pipe.write(line(await probe(), LOGS_PROBE_TAG, pid));
  const { endCursor: after } = await first;
  const operation = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const queued = locks.enqueueLocked(
    { lock },
    new AbortController().signal,
    async (_device, unlocked) => {
      started.resolve();
      await operation.promise;
      return unlocked.aborted;
    },
  );
  await started.promise;
  await delay(650);
  const timeout = read({ after, continuation: true, wait: "950ms" });
  await expect(timeout).rejects.toMatchObject({ code: "LOCK_REQUIRED" });
  operation.resolve();
  expect(await queued).toBe(false);
  await closed;
  expect(locks.list()).toEqual([]);
});

it("stops retrying on timeout and releases a pending marker on force unlock", async () => {
  const { locks, probe, read, query, source } = await host(15000);
  const mark = query({ mark: true }, new AbortController().signal, 800);
  const pipe = await source();
  const expired = await probe();
  expect(await mark).toMatchObject({
    state: "unavailable",
    sources: [{ reason: "Log probe timed out" }],
  });
  pipe.write(line(expired, LOGS_PROBE_TAG, pid));
  const waiting = read({ mark: true });
  locks.release({ deviceId, force: true });
  await expect(waiting).rejects.toMatchObject({ code: "LOCK_REQUIRED" });
});
