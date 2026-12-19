import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { AdbInput } from "./adb-input.ts";
import type { PreparedGesture } from "./input-gesture.ts";
import { SimulatorInput } from "./simulator-input.ts";

async function unexpectedRevalidation(): Promise<never> {
  throw new Error("Unexpected revalidation");
}

const android = {
  id: "serial",
  transportId: "7",
  platform: "android",
  state: "online",
  osVersion: "",
  model: "",
} as const;
const ios = { ...android, id: "udid", platform: "ios" } as const;
const point = { x: 12, y: 34 };
const end = { x: 80, y: 150 };
const tap = { action: "tap", point } as const;
const hold = { action: "longpress", point, durationMs: 650 } as const;
const swipe = { action: "swipe", point, end, durationMs: 300 } as const;
const deadlineMs = 4_000_000_000_000;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "muse-input-"));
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

function fakeAdb(motionEvents: boolean) {
  const { dir, log, read } = fixture();
  const script = join(dir, "adb");
  writeFileSync(
    script,
    `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const args = process.argv.slice(2);
const command = args.at(-1);
const log = (entry) => appendFileSync(${JSON.stringify(log)}, JSON.stringify(entry) + "\\n");
if (command.includes("dumpsys display")) {
  if (${motionEvents} && command.startsWith("input help"))
    console.log("  event <DOWN|UP|MOVE> <x> <y>");
  console.log("DisplayViewport{valid=true, displayId=0, orientation=0, logicalFrame=Rect(0, 0 - 100, 200)}");
} else {
  log(args);
  if (command.includes("motionevent")) {
    process.stdin.on("end", () => {
      log(["released after EOF"]);
      console.log("interrupted");
    });
    process.stdin.resume();
  }
}
`,
    { mode: 0o700 },
  );
  return { backend: new AdbInput(script), read };
}

it.skipIf(process.platform === "win32")(
  "sends the exact ADB command for each gesture without motion events",
  async () => {
    const { backend, read } = fakeAdb(false);
    const signal = new AbortController().signal;
    const onSubmit = vi.fn();
    for (const gesture of [tap, hold, swipe]) {
      const screen = await backend.screen(android, undefined, signal, false, gesture.action);
      expect(
        await backend.sendGesture(android, gesture, screen, {
          deadlineMs,
          signal,
          onSubmit,
          revalidate: unexpectedRevalidation,
        }),
      ).toBe("adb");
    }
    expect(onSubmit).toHaveBeenCalledTimes(3);
    expect(read()).toEqual([
      ["-t", "7", "shell", "-T", "input tap 12 34"],
      ["-t", "7", "shell", "-T", "input swipe 12 34 12 34 650"],
      ["-t", "7", "shell", "-T", "input swipe 12 34 80 150 300"],
    ]);
  },
);

it.skipIf(process.platform === "win32")(
  "waits for the interrupted ADB hold to release",
  async () => {
    const { backend, read } = fakeAdb(true);
    const controller = new AbortController();
    const { signal } = controller;
    const onSubmit = vi.fn();
    const screen = await backend.screen(android, undefined, signal, false, "longpress");
    const result = backend.sendGesture(android, hold, screen, {
      deadlineMs,
      signal,
      onSubmit,
      revalidate: unexpectedRevalidation,
    });
    expect(onSubmit).toHaveBeenCalledOnce();
    controller.abort(new RpcProtocolError("LOCK_REQUIRED", "Lock lost"));
    expect(await result).toBe("adb");

    const [command, released] = read();
    expect(command?.slice(0, -1)).toEqual(["-t", "7", "shell", "-T"]);
    expect(
      command
        ?.at(-1)
        ?.split("\n")
        .map((line) => line.trim()),
    ).toEqual([
      "input motionevent DOWN 12 34 || exit 1",
      "read -t 0.650 interrupt",
      "status=$?",
      "input motionevent UP 12 34 || exit 1",
      'if [ "$status" -le 128 ]; then echo interrupted; fi',
    ]);
    expect(released).toEqual(["released after EOF"]);
  },
);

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
  else if (line.startsWith("press ")) {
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
    expect(await backend.sendGesture(ios, gesture, screen, { deadlineMs, signal, onSubmit })).toBe(
      "indigo",
    );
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
  const result = backend.sendGesture(ios, hold, screen, { deadlineMs, signal, onSubmit });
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
    backend.sendGesture(ios, swipe, screen, { deadlineMs, signal, onSubmit }),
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
