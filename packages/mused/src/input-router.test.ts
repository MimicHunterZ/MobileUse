import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { afterEach, expect, it, vi } from "vitest";
import { type InputBackend, InputRouter } from "./input-router.ts";
import { LockManager } from "./lock-manager.ts";

afterEach(() => {
  vi.useRealTimers();
});

it.each(["timeout", "abort", "unlock", "expiry"])(
  "releases the device queue on %s during app discovery",
  async (mode) => {
    vi.useFakeTimers();
    const locks = new LockManager();
    const losingLock = mode === "unlock" || mode === "expiry";
    const { lockId: lock } = locks.acquire("dev", mode === "expiry" ? { ttlMs: 40 } : {});
    const controller = new AbortController();
    let finishScan!: () => void;
    const scan = new Promise<void>((resolve) => {
      finishScan = resolve;
    });
    const scanInputApps = vi.fn(() => scan);
    const resolveApp = vi.fn();
    const press = vi.fn<InputBackend["press"]>(async (device, point, _screen, options) => {
      options.onSubmit();
      return { deviceId: device.id, via: "adb", delivery: "sent", point };
    });
    const router = new InputRouter(
      locks,
      {
        getDevice: () => ({
          id: "dev",
          platform: "android",
          state: "online",
          model: "",
          osVersion: "",
        }),
        resolveApp,
      },
      { scanInputApps },
      { resolve: vi.fn() },
      {
        platform: "android",
        quantize: (point) => point,
        screen: async () => ({ width: 100, height: 100, rotation: 0 }),
        press,
      },
    );
    const params = { lock, action: "tap", deadlineMs: Date.now() + 1000 } as const;
    const first = router
      .run(
        { ...params, action: "swipe", target: { ref: 1 }, direction: "up", durationMs: 300 },
        losingLock ? 1000 : 50,
        controller.signal,
      )
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(0);
    expect(scanInputApps).toHaveBeenCalledWith("dev");
    if (mode === "abort") controller.abort(new RpcProtocolError("DISCONNECTED", "Client left"));
    if (mode === "unlock") locks.release({ deviceId: "dev", force: true });
    await vi.advanceTimersByTimeAsync(mode === "timeout" ? 50 : mode === "expiry" ? 40 : 0);
    const nextLock = losingLock ? locks.acquire("dev").lockId : lock;

    // A plain coordinate tap must not wait for the previous request's shared scan.
    const target = { x: 10, y: 20 };
    const next = router
      .run({ ...params, lock: nextLock, target }, 100, new AbortController().signal)
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(100);
    expect(await next).toMatchObject({ delivery: "sent", point: target });
    expect(await first).toMatchObject({
      code: losingLock ? "LOCK_REQUIRED" : mode === "timeout" ? "TIMEOUT" : "DISCONNECTED",
      data: { delivery: "not_sent" },
    });
    finishScan();
    await vi.advanceTimersByTimeAsync(0);
    expect(resolveApp).not.toHaveBeenCalled();
    expect(press).toHaveBeenCalledTimes(1);
  },
);
