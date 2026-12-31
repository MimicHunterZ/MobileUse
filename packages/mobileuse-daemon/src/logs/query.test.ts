import { duplexPair } from "node:stream";
import { checkSchema, LOGS_DELIVER, LogDeliverySchema } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import type { AndroidDevice } from "../discovery/device.ts";
import { LockManager } from "../lock-manager.ts";
import { handleLogs } from "./handler.ts";
import { output } from "./platform.ts";

vi.mock(import("./platform.ts"), () => ({
  output: vi.fn(),
  async *readChunks() {
    // Logcat -T 1 returns a tail record before live events.
    const tail = Buffer.alloc(30);
    tail.writeUInt16LE(2);
    tail.writeUInt16LE(28, 2);
    yield tail;
  },
}));

const device: AndroidDevice = {
  id: "device",
  transportId: "1",
  state: "online",
  platform: "android",
  model: "Pixel",
  osVersion: "15",
};

function listen(ready: (signal: AbortSignal) => Promise<boolean>) {
  const [a, b] = duplexPair();
  const connection = new RpcConnection(a);
  const consumer = new RpcConnection(b);
  onTestFinished(() => {
    connection.close();
    consumer.close();
  });
  consumer.onRequest(({ method, params }, signal) => {
    assert(method === LOGS_DELIVER && checkSchema(LogDeliverySchema, params));
    expect(params.payload).toEqual({ ready: true });
    return ready(signal);
  });
  const locks = new LockManager();
  const { lockId } = locks.acquire(device.id);
  const devices = { resolveSingleDevice: () => device };
  const shell = vi.mocked(output).mockReset().mockResolvedValue("");
  function launch(requestId: string) {
    return handleLogs(
      locks,
      devices,
      {
        lock: lockId,
        app: ["com.shop"],
        launch: true,
        follow: true,
        deadlineMs: Date.now() + 5000,
      },
      { connection, requestId, signal: new AbortController().signal },
    );
  }
  return { launch, shell, unlock: () => locks.release({ lockId }) };
}

it("finishes without launching when the consumer declines readiness", async () => {
  const { launch, shell } = listen(async () => false);
  await expect(launch("declined")).resolves.toEqual({});
  expect(shell).toHaveBeenCalledTimes(1);
});

it("cancels a pending ready acknowledgement on explicit unlock", async () => {
  const ready = Promise.withResolvers<AbortSignal>();
  const { launch, shell, unlock } = listen(async (signal) => {
    ready.resolve(signal);
    await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    return true;
  });
  const listening = launch("unlocked");
  const signal = await ready.promise;
  unlock();
  await expect(listening).rejects.toMatchObject({ code: "LOCK_REQUIRED" });
  await expect.poll(() => signal.aborted).toBe(true);
  expect(shell).toHaveBeenCalledTimes(1);
});

it("allows only one pending launch for the same device and app", async () => {
  const { launch, shell } = listen(async () => true);
  const starting = Promise.withResolvers<void>();
  const result = Promise.withResolvers<string>();
  shell.mockImplementation(async (_, args) => {
    const cmd = args.at(-1);
    if (cmd?.includes("resolve-activity")) return "com.shop/.MainActivity";
    if (!cmd?.includes("am start")) return "";
    starting.resolve();
    return result.promise;
  });
  const first = launch("first");
  await starting.promise;
  try {
    await expect(launch("second")).rejects.toMatchObject({ code: "DEVICE_BUSY" });
  } finally {
    result.resolve(
      "ACTIVITY MANAGER RUNNING PROCESSES\n  *APP* UID 10001 ProcessRecord{a 7:com.shop/u0a1}",
    );
  }
  await expect(first).rejects.toMatchObject({ code: "DEVICE_BUSY", data: { pid: 7 } });
  expect(shell.mock.calls.filter(([, args]) => args.at(-1)?.includes("am start"))).toHaveLength(1);
});
