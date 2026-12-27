import { once } from "node:events";
import { createServer, type Socket } from "node:net";
import { setImmediate } from "node:timers/promises";
import {
  IOS_SIMULATOR_PORT_START,
  PROTOCOL_VERSION,
  SdkMethod,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { encodeFrame, FrameDecoder, RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { AdbBackend } from "../discovery/adb-backend.ts";
import type { IosDevice } from "../discovery/device.ts";
import { SimctlBackend } from "../discovery/simctl-backend.ts";
import { AppLink } from "./app-link.ts";
import { Registry } from "./registry.ts";

// Redirect only this suite's port probes. Never connect to an actual simulator SDK.
const ports = vi.hoisted(() => new Map<number, number>());
vi.mock("node:net", async (importOriginal) => {
  const net = await importOriginal<typeof import("node:net")>();
  return {
    ...net,
    createConnection({ port }: { port: number }) {
      const target = ports.get(port);
      if (target) return net.createConnection({ host: "127.0.0.1", port: target });
      const socket = new net.Socket();
      queueMicrotask(() => socket.destroy());
      return socket;
    },
  };
});

function hello(udid: string, pid = 42): SessionHelloParams {
  return {
    protocol: PROTOCOL_VERSION,
    sdk: { version: "0.1.0", platform: "ios" },
    app: { id: "demo", name: "Demo", version: "1.0", pid },
    device: { simulatorUdid: udid, model: "iPhone", osVersion: "17" },
    screen: { width: 393, height: 852, unit: "pt", scale: 3, rotation: 0 },
    foreground: true,
    modules: [],
  };
}

function listen(params: SessionHelloParams | null) {
  return listenRaw((socket) => {
    new RpcConnection(socket).sendEvent(SdkMethod.SESSION_HELLO, params ?? {});
  });
}

async function listenRaw(accept: (socket: Socket) => void) {
  const clients = new Set<Socket>();
  const server = createServer((socket) => {
    clients.add(socket);
    socket.once("close", () => clients.delete(socket));
    accept(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port");
  const port = IOS_SIMULATOR_PORT_START + ports.size;
  ports.set(port, address.port);
  onTestFinished(async () => {
    ports.delete(port);
    for (const client of clients) client.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
}

function waitForAbort(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.throwIfAborted();
    signal.addEventListener("abort", () => reject(signal.reason), { once: true });
  });
}

function fixture() {
  const registry = new Registry();
  const simulators = new SimctlBackend();
  const devices: IosDevice[] = ["A", "B"].map((id) => ({
    id,
    platform: "ios",
    state: "online",
    model: "iPhone",
    osVersion: "17",
  }));
  const list = vi.spyOn(simulators, "listDevices").mockResolvedValue(devices);
  const running = vi
    .spyOn(simulators, "listRunningApps")
    .mockResolvedValue(new Map([[42, "demo"]]));
  const link = new AppLink(new AdbBackend("adb", "."), registry, {
    simulators,
    daemonVersion: "test",
  });
  onTestFinished(() => link.stop());
  const { signal } = new AbortController();
  return { registry, link, list, running, signal, devices, simulators };
}

it("ignores unused ports, malformed or incompatible hellos and rejected process identities", async () => {
  const { link, list, registry, running, signal } = fixture();
  await listen(null);
  await listen({ ...hello("unknown"), protocol: PROTOCOL_VERSION + 1 });
  await listen(hello("A", 43));
  await link.scanApps(undefined, signal);
  expect(list).toHaveBeenCalledTimes(1);
  expect(running).toHaveBeenCalledExactlyOnceWith("A", expect.any(AbortSignal));
  expect(registry.listApps()).toEqual([]);
});

it("reports only verified incompatible processes on the requested simulator", async () => {
  const { link, signal, registry } = fixture();
  const protocol = PROTOCOL_VERSION + 1;
  const reply = Promise.withResolvers<unknown>();
  await listenRaw((socket) => {
    const rpc = new RpcConnection(socket);
    rpc.onEvent(reply.resolve);
    rpc.sendEvent(SdkMethod.SESSION_HELLO, {
      ...hello("A"),
      protocol,
      futureField: true,
    });
  });
  await listen({ ...hello("B", 43), protocol });
  const [a, b] = await Promise.all([link.scanApps("A", signal), link.scanApps("B", signal)]);
  await expect(reply.promise).resolves.toMatchObject({
    method: SdkMethod.SESSION_REJECT,
    params: { code: "PROTOCOL_MISMATCH", expectedProtocol: PROTOCOL_VERSION },
  });
  expect(a).toMatchObject([
    {
      deviceId: "A",
      appId: "demo",
      pid: 42,
      sdkProtocol: protocol,
      mobileuseDaemonProtocol: PROTOCOL_VERSION,
    },
  ]);
  expect(b).toEqual([]);
  expect(registry.listApps()).toEqual([]);
});

it("scopes shared scan failures per caller, retains verified sessions and retries failed ports", async () => {
  const { link, registry, running, signal } = fixture();
  await listen(hello("A"));
  await listen(hello("B"));
  const failure = new Error("launchctl list failed");
  running.mockImplementation(async (udid) => {
    if (udid === "B") throw failure;
    return new Map([[42, "demo"]]);
  });
  const [a, b, all] = await Promise.allSettled([
    link.scanApps("A", signal),
    link.scanApps("B", signal),
    link.scanApps(undefined, signal),
  ]);
  expect(a.status).toBe("fulfilled");
  for (const result of [b, all]) {
    expect(result).toMatchObject({ status: "rejected", reason: { cause: failure } });
  }
  expect(running).toHaveBeenCalledTimes(2);
  const app = registry.resolveApp("A");
  expect(registry.listApps("B")).toEqual([]);
  await expect(link.scanInputApps("B", signal)).rejects.toThrow(/B.*launchctl list failed/);

  running.mockResolvedValue(new Map([[42, "demo"]]));
  await link.scanApps(undefined, signal);
  expect(registry.resolveApp("A")).toBe(app);
  expect(registry.resolveApp("B").appId).toBe("demo");
});

it("reports a failed refresh for a newly claimed simulator after a valid hello", async () => {
  const { link, list, running, signal, devices } = fixture();
  await listen(hello("new"));
  list.mockResolvedValueOnce(devices).mockRejectedValueOnce(new Error("simctl list failed"));
  await expect(link.scanApps(undefined, signal)).rejects.toThrow(/new.*simctl list failed/);
  expect(running).not.toHaveBeenCalled();
});

it("does not present a partial app list as complete when a second session cannot be checked", async () => {
  const { link, registry, running, signal } = fixture();
  await listen(hello("A"));
  await link.scanApps("A", signal);
  const first = registry.resolveApp("A");

  await listen(hello("A", 43));
  running.mockRejectedValueOnce(new Error("launchctl list failed"));
  await expect(link.scanApps("A", signal)).rejects.toThrow(/A.*launchctl list failed/);
  expect(registry.resolveApp("A")).toBe(first);
});

it("cancels one waiter without interrupting the shared ownership query", async () => {
  const { link, registry, running, signal } = fixture();
  await listen(hello("A"));
  const started = Promise.withResolvers<void>();
  const query = Promise.withResolvers<ReadonlyMap<number, string>>();
  running.mockImplementation(() => {
    started.resolve();
    return query.promise;
  });
  const controller = new AbortController();
  const cancelled = link.scanApps("A", controller.signal);
  const other = link.scanApps("A", signal);
  await started.promise;
  const reason = new Error("cancelled");
  controller.abort(reason);
  await expect(cancelled).rejects.toBe(reason);
  query.resolve(new Map([[42, "demo"]]));
  await other;
  expect(running).toHaveBeenCalledTimes(1);
  expect(registry.resolveApp("A").appId).toBe("demo");
});

it("keeps the same foreground session through idle pings, suspension and resume until a pong is lost", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { link, registry, signal } = fixture();
  let peer!: Socket;
  let pings = 0;
  await listenRaw((socket) => {
    peer = socket;
    const decoder = new FrameDecoder();
    socket.on("data", (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) {
        if (JSON.parse(frame.toString()).method === SdkMethod.PING) pings++;
      }
    });
    const rpc = new RpcConnection(socket);
    rpc.onRequest(() => ({}));
    rpc.sendEvent(SdkMethod.SESSION_HELLO, hello("A"));
  });
  await link.scanApps("A", signal);
  const app = registry.resolveApp("A");
  const advance = async (ms: number) => {
    vi.advanceTimersByTime(ms);
    // An ordered reply guarantees that the peer's previous pongs were processed.
    await app.connection.request("test.barrier", {});
    expect(registry.resolveApp("A")).toBe(app);
  };
  for (let i = 1; i <= 4; i++) {
    await advance(5000);
    expect(pings).toBe(i);
  }
  const resume = link.suspendHeartbeat(app);
  const other = link.suspendHeartbeat(app);
  resume();
  resume();
  await advance(16000);
  expect(pings).toBe(4);
  other();
  await advance(5000);
  expect(pings).toBe(5);
  peer.pause();
  vi.advanceTimersByTime(14999);
  expect(app.connection.isClosed).toBe(false);
  vi.advanceTimersByTime(1);
  expect(app.connection.isClosed).toBe(true);
  expect(registry.listApps()).toEqual([]);
});

it("sends welcome as the first frame even when ownership takes longer than the heartbeat interval", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { link, running, signal } = fixture();
  const query = Promise.withResolvers<ReadonlyMap<number, string>>();
  const started = Promise.withResolvers<void>();
  running.mockImplementation(() => {
    started.resolve();
    return query.promise;
  });
  // RpcConnection would consume and answer a premature ping even before welcome.
  const frames: unknown[] = [];
  const received = Promise.withResolvers<void>();
  await listenRaw((socket) => {
    const decoder = new FrameDecoder();
    socket.on("data", (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) frames.push(JSON.parse(frame.toString()));
      if (frames.length >= 2) received.resolve();
    });
    socket.write(
      encodeFrame(JSON.stringify({ method: SdkMethod.SESSION_HELLO, params: hello("A") })),
    );
  });
  const scan = link.scanApps("A", signal);
  await started.promise;
  vi.advanceTimersByTime(5001);
  query.resolve(new Map([[42, "demo"]]));
  await scan;
  vi.advanceTimersByTime(5001);
  await received.promise;
  expect(frames).toMatchObject([{ method: SdkMethod.SESSION_WELCOME }, { method: SdkMethod.PING }]);
});

it("drops an abandoned device refresh before retry and prevents its late result from publishing or scanning", async () => {
  const { link, registry, list, running, simulators, signal, devices } = fixture();
  const retain = vi.spyOn(simulators.input, "retainDevices");
  await listen(hello("A"));
  const stale = Promise.withResolvers<IosDevice[]>();
  onTestFinished(() => stale.resolve([]));
  const started = Promise.withResolvers<AbortSignal>();
  list.mockImplementationOnce((active) => {
    started.resolve(active);
    return stale.promise;
  });
  const request = new AbortController();
  const scan = link.scanApps("A", request.signal);
  const active = await started.promise;
  request.abort();
  await expect(scan).rejects.toBe(request.signal.reason);
  expect(active.aborted).toBe(true);
  await link.refreshDevices(undefined, signal);
  stale.resolve([]);
  await setImmediate();
  expect(list).toHaveBeenCalledTimes(2);
  expect(registry.listDevices()).toEqual(devices);
  expect(retain).toHaveBeenCalledExactlyOnceWith(devices);
  expect(running).not.toHaveBeenCalled();
});

it("stops a cancelled caller before the port scan even when another caller needs its refresh", async () => {
  const { link, registry, running, list, signal, devices } = fixture();
  await listen(hello("A"));
  const query = Promise.withResolvers<IosDevice[]>();
  onTestFinished(() => query.resolve(devices));
  const started = Promise.withResolvers<AbortSignal>();
  list.mockImplementation((active) => {
    started.resolve(active);
    return query.promise;
  });
  const controller = new AbortController();
  const scan = link.scanApps("A", controller.signal);
  const refresh = link.refreshDevices(undefined, signal);
  const active = await started.promise;
  controller.abort();
  await expect(scan).rejects.toBe(controller.signal.reason);
  expect(active.aborted).toBe(false);
  query.resolve(devices);
  await refresh;
  expect(list).toHaveBeenCalledTimes(1);
  expect(registry.listDevices()).toEqual(devices);
  expect(running).not.toHaveBeenCalled();
});

it("closes only unregistered sockets when the last scan waiter leaves and retries immediately", async () => {
  const { link, registry, running, signal } = fixture();
  const welcomed = Promise.withResolvers<void>();
  await listenRaw((socket) => {
    const rpc = new RpcConnection(socket);
    rpc.onEvent(({ method }) => {
      if (method === SdkMethod.SESSION_WELCOME) welcomed.resolve();
    });
    rpc.sendEvent(SdkMethod.SESSION_HELLO, hello("A"));
  });
  await listen(hello("B"));
  const started = Promise.withResolvers<AbortSignal>();
  const stale = Promise.withResolvers<ReadonlyMap<number, string>>();
  onTestFinished(() => stale.resolve(new Map()));
  running.mockImplementation(async (id, active) => {
    if (id === "A") return new Map([[42, "demo"]]);
    started.resolve(active);
    return stale.promise;
  });
  const request = new AbortController();
  const scan = link.scanApps(undefined, request.signal);
  const [active] = await Promise.all([started.promise, welcomed.promise]);
  const app = registry.resolveApp("A");
  request.abort();
  await expect(scan).rejects.toBe(request.signal.reason);
  expect(active.aborted).toBe(true);
  running.mockResolvedValue(new Map([[42, "demo"]]));
  await link.scanInputApps("B", signal);
  const second = registry.resolveApp("B");
  stale.resolve(new Map([[42, "demo"]]));
  await setImmediate();
  expect(registry.resolveApp("A")).toBe(app);
  expect(registry.resolveApp("B")).toBe(second);
  expect(running).toHaveBeenCalledTimes(3);
});

it("leaves an ownership query when its SDK disconnects without failing discovery", async () => {
  const { link, registry, running, signal } = fixture();
  const peer = Promise.withResolvers<Socket>();
  await listenRaw((socket) => {
    peer.resolve(socket);
    new RpcConnection(socket).sendEvent(SdkMethod.SESSION_HELLO, hello("A"));
  });
  const started = Promise.withResolvers<AbortSignal>();
  running.mockImplementation((_id, active) => {
    started.resolve(active);
    return waitForAbort(active);
  });
  const scan = link.scanApps("A", signal);
  const active = await started.promise;
  (await peer.promise).destroy();
  await scan;
  expect(active.aborted).toBe(true);
  expect(registry.listApps()).toEqual([]);
});

it("stops a pending port handshake without waiting for the hello timeout", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { link, registry } = fixture();
  const accepted = Promise.withResolvers<Socket>();
  await listenRaw((socket) => accepted.resolve(socket));
  const controller = new AbortController();
  const scan = link.scanApps("A", controller.signal);
  const socket = await accepted.promise;
  const closed = once(socket, "close");
  controller.abort();
  await expect(scan).rejects.toBe(controller.signal.reason);
  await closed;
  expect(registry.listApps()).toEqual([]);
});

it("aborts outstanding refresh and port queries when AppLink stops", async () => {
  const { link, registry, running, list, signal } = fixture();
  await listen(hello("A"));
  const query = Promise.withResolvers<AbortSignal>();
  running.mockImplementation((_id, active) => {
    query.resolve(active);
    return waitForAbort(active);
  });
  const scan = link.scanApps("A", signal);
  const ownership = await query.promise;
  const started = Promise.withResolvers<AbortSignal>();
  list.mockImplementation((active) => {
    started.resolve(active);
    return waitForAbort(active);
  });
  const refresh = link.refreshDevices(undefined, signal);
  const devices = await started.promise;
  const done = Promise.allSettled([scan, refresh]);
  await link.stop();
  expect((await done).map((r) => r.status)).toEqual(["rejected", "rejected"]);
  expect(ownership.aborted).toBe(true);
  expect(devices.aborted).toBe(true);
  expect(registry.listApps()).toEqual([]);
});
