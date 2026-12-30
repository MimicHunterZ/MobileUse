import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { Registry } from "../session/registry.ts";
import { bindDeviceInput } from "./input-dispatch.ts";
import type { PreparedGesture } from "./input-gesture.ts";
import { InputRouter } from "./input-router.ts";
import { SimulatorInput } from "./simulator-input.ts";

const ios = { id: "udid", platform: "ios", model: "", osVersion: "", state: "online" } as const;
const point = { x: 12, y: 34 };
const end = { x: 80, y: 150 };
const tap = { action: "tap", point } as const;
const hold = { action: "longpress", point, durationMs: 650 } as const;
const swipe = { action: "swipe", point, end, durationMs: 300 } as const;
const deadlineMs = 4_000_000_000_000;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-input-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "commands");
  writeFileSync(log, "");
  return {
    dir,
    log,
    read: () =>
      readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as string[]),
  };
}

const fakeHelper = String.raw`
const { appendFileSync } = require("node:fs");
const { createInterface } = require("node:readline");
const [path, mode] = process.argv.slice(1);
const log = (line) => appendFileSync(path, JSON.stringify([line]) + "\n");
let holding = false;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  log(line);
  if (line === "screen") console.log("100 200 90");
  else if (line.startsWith("release ")) console.log("released");
  else if (line.startsWith("doubletap ")) {
    console.log("tap 1");
    console.log("ready");
  } else if (line === "continue") {
    console.log("tap 2");
    console.log("sent");
  } else if (line.startsWith("press ")) {
    if (mode === "hold") holding = true;
    else if (mode === "crash") process.stdout.write("contact 12345 0.125 0.25\n", () => process.exit(1));
    else console.log("sent");
  }
});
lines.on("close", () => {
  if (holding) {
    log("released after EOF");
    console.log("released");
  }
});
`;

function fakeIndigo(mode = "normal") {
  const { log, read } = fixture();
  let clients = 0;
  const backend = new SimulatorInput(
    async () => () =>
      spawn(process.execPath, ["-e", fakeHelper, log, clients++ === 0 ? mode : "normal"]),
  );
  onTestFinished(() => backend.retainDevices([]));
  return { backend, read: () => read().flat(), clients: () => clients };
}

it("sends the exact Indigo gesture frame and duration", async () => {
  const { backend, read } = fakeIndigo();
  const signal = new AbortController().signal;
  const screen = await backend.screen(ios, undefined, signal, false);
  const onSubmit = vi.fn();
  for (const gesture of [tap, hold, swipe] satisfies PreparedGesture[]) {
    expect(
      await backend.sendPointGesture(ios, gesture, screen, { deadlineMs, signal, onSubmit }),
    ).toBe("indigo");
  }
  expect(onSubmit).toHaveBeenCalledTimes(3);
  expect(read()).toEqual([
    "screen",
    "press 100 200 90 12 34 4000000000000 50 12 34",
    "press 100 200 90 12 34 4000000000000 650 12 34",
    "press 100 200 90 12 34 4000000000000 300 80 150",
  ]);
});

it("uses the Indigo release receipt when an already submitted hold is cancelled", async () => {
  const { backend, read } = fakeIndigo("hold");
  const controller = new AbortController();
  const { signal } = controller;
  const screen = await backend.screen(ios, undefined, signal, false);
  const onSubmit = vi.fn();
  const result = backend.sendPointGesture(ios, hold, screen, { deadlineMs, signal, onSubmit });
  expect(onSubmit).toHaveBeenCalledOnce();
  controller.abort(new RpcProtocolError("TIMEOUT", "Expired"));
  await expect(result).rejects.toMatchObject({ code: "TIMEOUT", data: { release: "confirmed" } });
  expect(read()).toEqual([
    "screen",
    "press 100 200 90 12 34 4000000000000 650 12 34",
    "released after EOF",
  ]);
});

it("asks the replacement Indigo helper only to release the last acknowledged contact", async () => {
  const { backend, read, clients } = fakeIndigo("crash");
  const signal = new AbortController().signal;
  const screen = await backend.screen(ios, undefined, signal, false);
  const onSubmit = vi.fn();
  await expect(
    backend.sendPointGesture(ios, swipe, screen, { deadlineMs, signal, onSubmit }),
  ).rejects.toMatchObject({ code: "DISCONNECTED", data: { release: "confirmed" } });
  expect(onSubmit).toHaveBeenCalledOnce();
  expect(clients()).toBe(2);
  expect(read()).toEqual([
    "screen",
    "press 100 200 90 12 34 4000000000000 300 80 150",
    "screen",
    "release 12345 0.125 0.25",
  ]);
});

function simulatorRpc() {
  const { backend, read } = fakeIndigo();
  const locks = new LockManager();
  const { lockId: lock } = locks.acquire(ios.id);
  const run = bindDeviceInput(
    locks,
    new InputRouter(
      { getDevice: () => ios, resolveApp: vi.fn() },
      { scanApps: vi.fn() },
      { resolve: vi.fn() },
    ),
    new Registry(),
    undefined,
    backend,
  );
  const input = (params: object) => {
    const timeoutMs = 10_000;
    return run(
      { lock, deadlineMs: Date.now() + timeoutMs, ...params } as Parameters<typeof run>[0],
      timeoutMs,
      new AbortController().signal,
      {},
    );
  };
  return { input, read };
}

it("routes a tap to the simulator backend with one press and an indigo receipt", async () => {
  const { input, read } = simulatorRpc();
  await expect(input({ action: "tap", target: point })).resolves.toEqual({
    deviceId: ios.id,
    via: "indigo",
    delivery: "sent",
    point,
  });
  expect(read().filter((line) => line.startsWith("press "))).toEqual([
    expect.stringMatching(/^press 100 200 90 12 34 \d+ 50 12 34$/),
  ]);
});

it("submits a simulator doubletap as one helper command", async () => {
  const { input, read } = simulatorRpc();
  const run = input({ action: "doubletap", target: point, intervalMs: 125 });
  await expect(run).resolves.toMatchObject({ via: "indigo", delivery: "sent", point });
  const commands = read().filter((line) => /^(doubletap|press) /.test(line));
  expect(commands).toEqual([expect.stringMatching(/^doubletap 100 200 90 12 34 \d+ 50 125$/)]);
});

it("rejects a simulator point outside the display before any press", async () => {
  const { input, read } = simulatorRpc();
  await expect(input({ action: "tap", target: { x: 100, y: 10 } })).rejects.toMatchObject({
    code: "INVALID_ARGS",
  });
  expect(read().filter((line) => /^(press|doubletap|drag) /.test(line))).toEqual([]);
});

it("rejects planned CANCEL before contacting Indigo", async () => {
  const { input, read } = simulatorRpc();
  await expect(
    input({
      action: "gesture",
      endAction: "cancel",
      tracks: [
        [
          [0, 5, 6],
          [25, 5, 6],
        ],
      ],
    }),
  ).rejects.toMatchObject({
    code: "UNSUPPORTED",
    data: { delivery: "not_sent" },
  });
  expect(read()).toEqual([]);
});
