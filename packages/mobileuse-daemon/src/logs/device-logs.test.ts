import { randomUUID } from "node:crypto";
import { EventEmitter, on, once } from "node:events";
import { createServer, Socket } from "node:net";
import { duplexPair } from "node:stream";
import { setTimeout as delay, setImmediate } from "node:timers/promises";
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

async function host(ttlMs: number) {
  const listener = createServer((socket) => socket.write("Filtering the log data\n"));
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
  const logs = new DeviceLogs(
    deviceId,
    "ios",
    logBudget({}),
    (sink) =>
      openLogStream(
        {
          platform: "ios",
          command: process.execPath,
          args: [
            "-e",
            `require("node:net").connect(${address.port},"127.0.0.1").pipe(process.stdout)`,
          ],
          decode: decodeIos,
          async identify(target) {
            process.kill(target.pid, 0);
            return (record) => record.path === process.execPath;
          },
          systemProcess: (record) => iosSystemProcess(record.path),
        },
        sink,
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
  expect((await read({ scope: "all" })).entries.map((entry) => entry.message)).toEqual([current]);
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

it("ends idle system and combined log waits when the device disconnects", async () => {
  const { connect, lock, locks, probe, read, registry, source } = await host(15000);
  const waiting = Promise.all([
    read({ scope: "all", wait: "2s" }),
    read({ scope: "system", wait: "2s" }),
  ]);
  await setImmediate();
  registry.updateDevices([]);
  for (const result of await waiting) {
    expect(result).toMatchObject({
      state: "disconnected",
      sources: [{ source: "system", state: "disconnected", reason: "Device disconnected" }],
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
  pipe.write(system + line(marker, LOGS_PROBE_TAG, pid));
  const { endCursor: after } = await waiting;
  expect(await read({ scope: "all" })).toMatchObject({
    state: "active",
    entries: [],
    sources: [
      { source: "system", state: "starting" },
      { source: "app", state: "active" },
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
  expect((await read({ after, scope: "all" })).entries.map((row) => row.message)).toEqual([
    "action",
    "service",
  ]);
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
