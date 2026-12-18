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
