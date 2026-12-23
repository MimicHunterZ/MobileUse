import { once } from "node:events";
import { createServer } from "node:net";
import {
  IOS_SIMULATOR_PORT_START,
  PROTOCOL_VERSION,
  SdkMethod,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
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

async function listen(params: SessionHelloParams | null) {
  const clients = new Set<RpcConnection>();
  const server = createServer((socket) => {
    const rpc = new RpcConnection(socket, {
      onClose: () => {
        clients.delete(rpc);
      },
    });
    clients.add(rpc);
    rpc.sendEvent(SdkMethod.SESSION_HELLO, params ?? {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a TCP port");
  const port = IOS_SIMULATOR_PORT_START + ports.size;
  ports.set(port, address.port);
  onTestFinished(async () => {
    ports.delete(port);
    for (const client of clients) client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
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
  return { registry, link, list, running, signal, devices };
}

it("ignores unused ports, malformed or incompatible hellos and rejected process identities", async () => {
  const { link, list, registry, running, signal } = fixture();
  await listen(null);
  await listen({ ...hello("unknown"), protocol: PROTOCOL_VERSION + 1 });
  await listen(hello("A", 43));
  await link.scanApps(undefined, signal);
  expect(list).toHaveBeenCalledTimes(1);
  expect(running).toHaveBeenCalledExactlyOnceWith("A");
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
