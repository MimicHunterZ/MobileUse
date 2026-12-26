import { describe, expect, it } from "vitest";
import type { DiscoveredDevice } from "./discovery/device.ts";
import { LockManager } from "./lock-manager.ts";
import { Registry } from "./session/registry.ts";

describe("LockManager.enqueueLocked", () => {
  it("propagates failure only to the caller and runs the next task", async () => {
    const locks = new LockManager();
    const lock = locks.acquire("dev").lockId;
    const signal = new AbortController().signal;
    const failed = locks.enqueueLocked({ lock }, signal, async () => {
      throw new Error("boom");
    });
    const next = locks.enqueueLocked({ lock }, signal, async () => "ok");

    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });

  it("renews only at enqueue and rejects the old owner's queued work after replacement", async () => {
    let now = 0;
    const locks = new LockManager(() => now);
    const lock = locks.acquire("dev", { ttlMs: 10 }).lockId;
    const signal = new AbortController().signal;
    const order: string[] = [];
    now = 9;
    const running = locks.enqueueLocked({ lock }, signal, async () => {
      now = 19;
      return locks.acquire("dev").lockId;
    });
    const stale = locks.enqueueLocked({ lock }, signal, async () => order.push("stale"));
    now = 15;
    const replacement = await running;
    await expect(stale).rejects.toMatchObject({ code: "LOCK_REQUIRED" });
    await locks.enqueueLocked({ lock: replacement }, signal, async () => order.push("new"));
    expect(order).toEqual(["new"]);
  });
});

describe("device disconnection under an existing lock", () => {
  const phone = { id: "phone", model: "Phone", osVersion: "15", state: "online" } as const;
  const online = { ...phone, platform: "android", transportId: "7" } as const;
  const other = { ...online, id: "tablet", transportId: "9" };
  const changes: Record<string, DiscoveredDevice[]> = {
    removal: [],
    offline: [{ ...online, state: "offline" }],
    unauthorized: [{ ...online, state: "unauthorized" }],
    transport: [{ ...online, transportId: "8" }],
    platform: [{ ...phone, platform: "ios" }],
  };

  it.each(Object.entries(changes))(
    "notifies once on %s without renewing or unlocking",
    async (_, next) => {
      let now = 0;
      const locks = new LockManager(() => now);
      const disconnected: { id: string; current: DiscoveredDevice | undefined }[] = [];
      const registry = new Registry(undefined, (deviceId) => {
        disconnected.push({ id: deviceId, current: registry.getDevice(deviceId) });
        locks.deviceDisconnected(deviceId);
      });
      registry.updateDevices([online, other]);
      const { lockId } = locks.acquire(online.id, { ttlMs: 10_000 });
      now = 9000;
      registry.updateDevices([{ ...online, model: "new name" }, other]);
      expect(disconnected).toEqual([]);
      registry.updateDevices([...next, other]);
      registry.updateDevices([...next, other]);
      expect(disconnected).toEqual([{ id: online.id, current: next[0] }]);
      expect(locks.getLockForDevice(online.id)).toMatchObject({ lockId, expiresIn: "1s" });
      now = 10_000;
      expect(locks.getLockForDevice(online.id)).toBeNull();
      await locks.close();
    },
  );
});
