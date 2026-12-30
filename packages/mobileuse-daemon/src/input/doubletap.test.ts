import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { pointPlan, TouchReceipt } from "./adb-plan.ts";
import { DoubleTap } from "./doubletap.ts";
import { receiveInputLine } from "./input-backend.ts";
import { executeInput, type InputSubmission } from "./input-execution.ts";
import { prepareGesture } from "./input-gesture.ts";

function execute(send: (options: InputSubmission, unlock: () => void) => Promise<void>) {
  const locks = new LockManager();
  const { lockId } = locks.acquire("device");
  return executeInput(
    locks,
    { lock: lockId, deadlineMs: Date.now() + 5000 },
    5000,
    new AbortController().signal,
    async () => ({
      checkBeforeSend() {},
      send: (options) => send(options, () => locks.release({ lockId })),
    }),
  );
}

it("preserves both confirmations when the adb process fails after its last output", async () => {
  const result = execute(async (options) => {
    const receipt = new TouchReceipt(
      pointPlan({ action: "doubletap", point: { x: 12, y: 34 }, intervalMs: 125 }),
      options.onSubmit(),
    );
    for (const line of ["contacts [100,[0,12,34]]", "frame 0 1", "idle", "frame 1 2", "next"])
      receipt.receive(line);
    receipt.allowSecondTap();
    for (const line of ["contacts [230,[0,12,34]]", "frame 2 130", "idle", "frame 3 131"])
      receipt.receive(line);
    throw new RpcProtocolError("DISCONNECTED", "adb exited");
  });
  await expect(result).rejects.toMatchObject({
    code: "DISCONNECTED",
    data: { delivery: "unknown", release: "confirmed", completedTaps: 2 },
  });
});

it.each([
  { events: ["tap 1", "released"], count: 1 },
  { events: ["tap 1", "ready", "released"], count: 1 },
  { events: ["tap 1", "ready", "tap 2", "released"], count: 2 },
])("keeps acknowledged contacts when interrupted after $events", async ({ events, count }) => {
  const result = execute(async (options) => {
    const input = new DoubleTap(options.onSubmit());
    for (const event of events) input.receive(event);
    throw new RpcProtocolError("TIMEOUT", "Interrupted", { release: "confirmed" });
  });
  await expect(result).rejects.toMatchObject({
    code: "TIMEOUT",
    data: { delivery: "unknown", release: "confirmed", completedTaps: count },
  });
});

it("blocks the second contact when the device is unlocked during the interval", async () => {
  const stdin = new PassThrough();
  const result = execute(async (options, unlock) => {
    const input = new DoubleTap(options.onSubmit());
    input.receive("tap 1");
    unlock();
    receiveInputLine(input, "ready", stdin);
  });
  await expect(result).rejects.toMatchObject({
    code: "LOCK_REQUIRED",
    data: { delivery: "unknown", release: "confirmed", completedTaps: 1 },
  });
  expect(stdin.read()).toBeNull();
});

it("reports unknown release once the second contact is allowed", async () => {
  const result = execute(async (options) => {
    const input = new DoubleTap(options.onSubmit());
    input.receive("tap 1");
    input.receive("ready");
    throw new RpcProtocolError("DISCONNECTED", "Device lost");
  });
  await expect(result).rejects.toMatchObject({
    data: { delivery: "unknown", release: "unknown", completedTaps: 1 },
  });
});

it.each(
  [["sent"], ["ready"], ["tap 1", "ready", "sent"], ["tap 1", "tap 2"]].map((events) => ({
    events,
  })),
)("rejects incomplete or unordered confirmations $events", async ({ events }) => {
  const result = execute(async (options) => {
    const input = new DoubleTap(options.onSubmit());
    for (const event of events) input.receive(event);
  });
  await expect(result).rejects.toMatchObject({ code: "PROTOCOL_MISMATCH" });
});

it("preserves interval and quantized snapshot point through one complete exchange", async () => {
  const point = { x: 40, y: 60 };
  const gesture = prepareGesture(
    { action: "doubletap", target: { ref: 12 }, intervalMs: 125, deadlineMs: Date.now() + 5000 },
    { width: 100, height: 100, rotation: 0 },
    {
      start: {
        shape: { bounds: { x: 20, y: 40, width: 40, height: 40 }, paths: [] },
        window: { x: 0, y: 0, width: 100, height: 100 },
        touchable: true,
        avoid: [],
      },
    },
    ({ x, y }) => ({ x: Math.round(x), y: Math.round(y) }),
  );
  expect(gesture).toEqual({ action: "doubletap", intervalMs: 125, point });
  await execute(async (options) => {
    if (gesture.action !== "doubletap") throw new Error("Expected doubletap");
    const receipt = new TouchReceipt(pointPlan(gesture), options.onSubmit());
    for (const line of ["contacts [100,[0,40,60]]", "frame 0 1", "idle", "frame 1 2"])
      expect(receipt.receive(line)).toBe("progress");
    expect(receipt.receive("next")).toBe("next");
    receipt.allowSecondTap();
    for (const line of ["contacts [230,[0,40,60]]", "frame 2 130", "idle", "frame 3 131"])
      expect(receipt.receive(line)).toBe("progress");
    expect(receipt.receive("sent")).toBe("terminal");
    expect(receipt.progress.finish("sent", options.signal)).toBe(131);
  });
});

it.skipIf(process.platform !== "darwin")(
  "reports every confirmed Indigo tap before the terminal status",
  () => {
    const binary = join(tmpdir(), `doubletap-${randomUUID()}`);
    onTestFinished(() => rmSync(binary, { force: true }));
    execFileSync("xcrun", [
      "--sdk",
      "macosx",
      "clang",
      "-fobjc-arc",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-framework",
      "Foundation",
      join(import.meta.dirname, "../../native/doubletap.test.m"),
      join(import.meta.dirname, "../../native/indigo-gesture.m"),
      "-o",
      binary,
    ]);
    expect(execFileSync(binary, { encoding: "utf8" }).trim().split("\n")).toEqual([
      "tap 1",
      "released",
      "tap 1",
      "tap 2",
      "released",
      "tap 1",
      "tap 2",
      "sent",
    ]);
  },
);
