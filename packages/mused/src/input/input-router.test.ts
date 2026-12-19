import { PassThrough } from "node:stream";
import { PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { type ConnectedApp, Registry } from "../session/registry.ts";
import type { InputBackend } from "./input-backend.ts";
import { bindDeviceInput } from "./input-dispatch.ts";
import { InputRouter } from "./input-router.ts";
import type { TargetResolver } from "./target-resolver.ts";

afterEach(() => {
  vi.useRealTimers();
});

it("keeps the device queue occupied until a submitted swipe finishes after unlock", async () => {
  vi.useFakeTimers();
  const locks = new LockManager();
  const device = {
    id: "dev",
    platform: "android",
    state: "online",
    model: "",
    osVersion: "",
  } as const;
  const { lockId } = locks.acquire(device.id);
  let finishSwipe!: () => void;
  const swipeDone = new Promise<void>((resolve) => {
    finishSwipe = resolve;
  });
  const sendGesture = vi.fn<InputBackend["sendGesture"]>(
    async (_device, gesture, _screen, options) => {
      options.onSubmit();
      if (gesture.action === "swipe") await swipeDone;
      return "adb";
    },
  );
  const run = bindDeviceInput(
    locks,
    new InputRouter(
      { getDevice: () => device, resolveApp: vi.fn() },
      { scanInputApps: vi.fn() },
      { resolve: vi.fn() },
    ),
    new Registry(),
    {
      platform: "android",
      quantize: (point) => point,
      screen: async () => ({ width: 100, height: 100, rotation: 0 }),
      sendGesture,
    },
  );
  const sent = () => sendGesture.mock.calls.map(([, gesture]) => gesture);
  const timeoutMs = 10_000;
  const deadlineMs = Date.now() + timeoutMs;
  const point = { x: 20, y: 80 };
  const end = { x: 20, y: 10 };
  const firstReceipt = vi.fn();
  void run(
    { lock: lockId, action: "swipe", target: point, end, durationMs: 1000, deadlineMs },
    timeoutMs,
    new AbortController().signal,
    {},
  ).then(firstReceipt, firstReceipt);
  await vi.advanceTimersByTimeAsync(0);
  expect(sent()).toEqual([{ action: "swipe", point, end, durationMs: 1000 }]);

  locks.release({ lockId });
  const nextLock = locks.acquire(device.id).lockId;
  const target = { x: 50, y: 50 };
  const nextReceipt = vi.fn();
  void run(
    { lock: nextLock, action: "tap", target, deadlineMs },
    timeoutMs,
    new AbortController().signal,
    {},
  ).then(nextReceipt, nextReceipt);
  await vi.advanceTimersToNextTimerAsync();
  expect(firstReceipt).toHaveBeenCalledWith(
    expect.objectContaining({
      code: "LOCK_REQUIRED",
      data: { delivery: "unknown", release: "unknown" },
    }),
  );
  expect(sent()).toEqual([{ action: "swipe", point, end, durationMs: 1000 }]);

  finishSwipe();
  await vi.advanceTimersByTimeAsync(0);
  expect(sent()).toEqual([
    { action: "swipe", point, end, durationMs: 1000 },
    { action: "tap", point: target },
  ]);
  expect(nextReceipt).toHaveBeenCalledExactlyOnceWith({
    deviceId: device.id,
    via: "adb",
    delivery: "sent",
    point: target,
  });
});

function liveRouter() {
  const locks = new LockManager();
  const device = {
    id: "dev",
    platform: "android",
    state: "online",
    model: "",
    osVersion: "",
  } as const;
  const lock = locks.acquire(device.id).lockId;
  const display = { width: 100, height: 100, rotation: 0 } as const;
  const connection = new RpcConnection(new PassThrough());
  onTestFinished(() => connection.close());
  const app: ConnectedApp = {
    socketKey: "app",
    deviceId: device.id,
    appId: "demo",
    pid: 123,
    connection,
    foreground: true,
    hello: {
      protocol: PROTOCOL_VERSION,
      sdk: { version: "0.1.0", platform: "android" },
      app: { id: "demo", name: "Demo", version: "0.1.0", pid: 123 },
      device: { osVersion: "", model: "", simulatorUdid: null },
      screen: { ...display, unit: "px", scale: 1 },
      foreground: true,
      modules: [],
    },
  };
  const scanInputApps = vi.fn();
  let sessionCurrent = true;
  const resolve = vi.fn<TargetResolver["resolve"]>(async () => ({
    screen: display,
    isCurrent: () => sessionCurrent,
    start: {
      shape: { bounds: { x: 20, y: 40, width: 40, height: 40 }, paths: [] },
      window: { x: 0, y: 0, width: 100, height: 100 },
      touchable: true,
      avoid: [],
    },
  }));
  const sendGesture = vi.fn<InputBackend["sendGesture"]>(
    async (_device, _gesture, _screen, options) => {
      options.onSubmit();
      return "adb";
    },
  );
  const screen = vi.fn<InputBackend["screen"]>(async () => display);
  const run = bindDeviceInput(
    locks,
    new InputRouter(
      { getDevice: () => device, resolveApp: () => app },
      { scanInputApps },
      { resolve },
    ),
    new Registry(),
    { platform: "android", quantize: (p) => p, screen, sendGesture },
  );
  return {
    run,
    lock,
    resolve,
    scanInputApps,
    sendGesture,
    screen,
    display,
    disconnect: () => {
      sessionCurrent = false;
    },
  };
}

it("queries each referenced gesture and skips lookup for coordinates", async () => {
  const { run, lock, resolve, scanInputApps, sendGesture } = liveRouter();
  const params = { lock, deadlineMs: Date.now() + 10000 };
  const target = { ref: 7 };
  const signal = new AbortController().signal;
  const receipt = { deviceId: "dev", via: "adb", delivery: "sent" };
  const refReceipt = { ...receipt, point: { x: 40, y: 60 }, target: "@7" };
  expect(await run({ ...params, action: "tap", target }, 10000, signal, {})).toEqual(refReceipt);
  expect(
    await run({ ...params, action: "longpress", target, durationMs: 650 }, 10000, signal, {}),
  ).toEqual(refReceipt);

  const point = { x: 18, y: 73 };
  const end = { x: 19, y: 21 };
  expect(
    await run(
      { ...params, action: "swipe", target: point, end, durationMs: 300 },
      10000,
      signal,
      {},
    ),
  ).toEqual({
    ...receipt,
    point,
    end,
  });
  expect(sendGesture.mock.calls.map(([, gesture]) => gesture)).toEqual([
    { action: "tap", point: { x: 40, y: 60 } },
    { action: "longpress", point: { x: 40, y: 60 }, durationMs: 650 },
    { action: "swipe", point, end, durationMs: 300 },
  ]);
  expect(resolve.mock.calls.map(([, refs]) => refs.ref)).toEqual([7, 7]);
  expect(scanInputApps).toHaveBeenCalledTimes(2);
});

it("does not send a reference swipe if its session expires during the final screen read", async () => {
  const { run, lock, resolve, screen, display, sendGesture, disconnect } = liveRouter();
  screen.mockResolvedValueOnce(display).mockImplementationOnce(async () => {
    disconnect();
    return display;
  });

  await expect(
    run(
      {
        lock,
        action: "swipe",
        target: { ref: 7 },
        direction: "up",
        durationMs: 300,
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      {},
    ),
  ).rejects.toMatchObject({ code: "STALE_REF", data: { delivery: "not_sent" } });
  expect(resolve.mock.calls.map(([, refs]) => refs.ref)).toEqual([7]);
  expect(screen).toHaveBeenCalledTimes(2);
  expect(sendGesture).not.toHaveBeenCalled();
});
