import { describe, expect, it } from "vitest";
import { LockManager } from "./lock-manager.ts";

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

it("keeps expiry, explicit release and reentrant acquisition independent across devices", () => {
  let now = 0;
  const locks = new LockManager(() => now);
  const a = locks.acquire("a", { ttlMs: 10 });
  const b = locks.acquire("b", { ttlMs: 20 });
  const expired = locks.authorize(a.lockId, "a").unlocked;
  const released = locks.authorize(b.lockId, "b").unlocked;
  const replacements: string[] = [];
  released.addEventListener("abort", () => replacements.push(locks.acquire("b").lockId));

  now = 10;
  expect(locks.list()).toEqual([b]);
  expect(expired.aborted).toBe(false);
  expect(() => locks.release({ lockId: a.lockId })).toThrow(/invalid or expired/);
  expect(() => locks.release({ deviceId: "a", lockId: b.lockId })).toThrow(/conflicts/);
  expect(locks.release({ force: true, deviceId: "b" })).toEqual({
    released: true,
    deviceId: "b",
    lockId: b.lockId,
  });
  expect(released.reason).toMatchObject({ code: "LOCK_REQUIRED" });
  expect(() => locks.authorize(b.lockId, "b")).toThrow(/invalid or expired/);
  expect(locks.list().map(({ lockId }) => lockId)).toEqual(replacements);
  expect(replacements).toHaveLength(1);
});
