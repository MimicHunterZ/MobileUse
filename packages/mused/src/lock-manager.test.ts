import { afterEach, describe, expect, it, vi } from "vitest";
import { LockManager } from "./lock-manager.ts";

describe("LockManager.enqueue", () => {
  const onUnhandled = vi.fn();

  afterEach(() => {
    process.off("unhandledRejection", onUnhandled);
    onUnhandled.mockReset();
  });

  it("propagates task failure to the caller without leaking an unhandled rejection", async () => {
    process.on("unhandledRejection", onUnhandled);
    const locks = new LockManager();

    await expect(
      locks.enqueue("dev", async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");
    await new Promise((resolve) => setImmediate(resolve));

    expect(onUnhandled).not.toHaveBeenCalled();
  });

  it("keeps running queued tasks after a failure", async () => {
    const locks = new LockManager();
    const failed = locks.enqueue("dev", async () => {
      throw new Error("boom");
    });
    const next = locks.enqueue("dev", async () => "ok");

    await expect(failed).rejects.toThrow("boom");
    await expect(next).resolves.toBe("ok");
  });
});
