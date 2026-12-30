import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it, onTestFinished } from "vitest";
import { AdbBackend } from "../discovery/adb-backend.ts";
import { LockManager } from "../lock-manager.ts";
import { AppLink } from "../session/app-link.ts";
import { Registry } from "../session/registry.ts";
import { bindDeviceInput } from "./input-dispatch.ts";
import { InputRouter } from "./input-router.ts";
import { LiveResolver } from "./live-resolver.ts";
import { SimulatorInput } from "./simulator-input.ts";

const ios = { id: "udid", platform: "ios", model: "", osVersion: "", state: "online" } as const;
const point = { x: 12, y: 34 };
const cancel = {
  action: "gesture",
  endAction: "cancel",
  tracks: [
    [
      [0, 5, 6],
      [25, 5, 6],
    ],
  ],
};

function simulatorRpc(via: "indigo" | "dtuhid", scenario = "normal") {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-input-"));
  const log = join(dir, "commands");
  writeFileSync(log, "");
  const read = () => readFileSync(log, "utf8").split("\n").filter(Boolean);
  const peer = join(import.meta.dirname, "../../test/simulator-peer.ts");
  const backend = new SimulatorInput(
    async () => () => spawn(process.execPath, [peer, log, via, scenario]),
  );
  const locks = new LockManager();
  const { lockId: lock } = locks.acquire(ios.id);
  const registry = new Registry(dir);
  registry.updateDevices([ios]);
  const link = new AppLink(new AdbBackend("adb", dir), registry, { daemonVersion: "test" });
  onTestFinished(async () => {
    await backend.close();
    await link.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  const run = bindDeviceInput(
    locks,
    new InputRouter(registry, link, new LiveResolver(registry)),
    registry,
    undefined,
    backend,
  );
  const input = (params: object) =>
    run(
      { lock, deadlineMs: Date.now() + 10000, ...params } as Parameters<typeof run>[0],
      10000,
      new AbortController().signal,
      {},
    );
  return { input, read, unlock: () => locks.release({ lockId: lock }) };
}

it.each(["indigo", "dtuhid"] as const)(
  "submits each %s plan once after readiness and screen revalidation",
  async (via) => {
    const { input, read } = simulatorRpc(via);
    for (const [params, times] of [
      [{ action: "tap" }, [0, 50]],
      [{ action: "longpress", durationMs: 650 }, [0, 650]],
      [{ action: "swipe", end: { x: 80, y: 150 }, durationMs: 300 }, [0, 300]],
      [
        { action: "drag", end: { x: 80, y: 150 }, durationMs: 1, holdMs: 800, pauseMs: 300 },
        [0, 800, 801, 1101],
      ],
      [{ action: "doubletap", intervalMs: 125 }, [0, 50, 175, 225]],
    ] as const) {
      const start = read().length;
      await expect(input({ ...params, target: point })).resolves.toMatchObject({
        via,
        delivery: "sent",
        point,
      });
      const sent = read().slice(start);
      expect(sent).toEqual([
        "screen",
        expect.stringMatching(/^plan /),
        "screen",
        expect.stringMatching(/^gesture 100 200 90 \d+$/),
        ...(params.action === "doubletap" ? ["continue"] : []),
      ]);
      const plan = JSON.parse(sent[1]?.slice(5) ?? "");
      expect(plan.action).toBe(params.action);
      expect(plan.frames.map((f: { time: number }) => f.time)).toEqual(times);
      expect(plan.frames[0].segments[0].slice(0, 3)).toEqual([0, 12, 34]);
    }
  },
);

it("accepts planned cancellation only for DTUHID", async () => {
  const legacy = simulatorRpc("indigo");
  await expect(legacy.input(cancel)).rejects.toMatchObject({
    code: "UNSUPPORTED",
    data: { delivery: "not_sent" },
  });
  expect(legacy.read().some((line) => line.startsWith("gesture "))).toBe(false);
  const modern = simulatorRpc("dtuhid");
  await expect(modern.input(cancel)).resolves.toEqual({
    action: "gesture",
    deviceId: ios.id,
    via: "dtuhid",
    plannedDurationMs: 25,
    actualDurationMs: 25,
    delivery: "sent",
    release: "confirmed",
  });
  expect(modern.read()[1]).toContain('"endAction":"cancel"');
});

it("does not submit a point outside the display", async () => {
  const { input, read } = simulatorRpc("dtuhid");
  await expect(input({ action: "tap", target: { x: 100, y: 10 } })).rejects.toMatchObject({
    code: "INVALID_ARGS",
    data: { delivery: "not_sent" },
  });
  expect(read()).toEqual(["screen"]);
});

it.each(["indigo", "dtuhid"] as const)(
  "waits for %s release after unlock during a hold",
  async (via) => {
    const { input, read, unlock } = simulatorRpc(via, "hold");
    const result = input({ action: "longpress", target: point, durationMs: 650 });
    const assertion = expect(result).rejects.toMatchObject({
      code: "LOCK_REQUIRED",
      data: { delivery: "unknown", release: "confirmed" },
    });
    while (!read().some((line) => line.startsWith("gesture "))) await sleep(5);
    unlock();
    await assertion;
  },
);

it.each(["indigo", "dtuhid"] as const)(
  "recovers only Indigo contacts after %s helper loss",
  async (via) => {
    const { input, read } = simulatorRpc(via, "crash");
    await expect(
      input({ action: "swipe", target: point, end: { x: 80, y: 150 }, durationMs: 300 }),
    ).rejects.toMatchObject({
      code: "DISCONNECTED",
      data: { delivery: "unknown", release: via === "indigo" ? "confirmed" : "unknown" },
    });
    expect(read().slice(4)).toEqual(
      via === "indigo" ? ["screen", "release tracks 12345 0 [[0,0.125,0.25]]"] : [],
    );
  },
);
