import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { LockManager } from "../lock-manager.ts";
import { Registry } from "../session/registry.ts";
import { AdbInput } from "./adb-input.ts";
import { bindDeviceInput } from "./input-dispatch.ts";
import type { PreparedGesture } from "./input-gesture.ts";
import { InputRouter } from "./input-router.ts";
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
        await backend.sendPointGesture(android, gesture, screen, {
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
    const result = backend.sendPointGesture(android, hold, screen, {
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
      { scanInputApps: vi.fn() },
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

it.skipIf(process.platform === "win32")(
  "completes ADB doubletap when read -t exits 1 on timeout and cancels when interrupted",
  async () => {
    const { dir, log } = fixture();
    const script = join(dir, "adb");
    writeFileSync(
      script,
      `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const args = process.argv.slice(2);
const command = args.at(-1);
if (command.includes("dumpsys display")) {
  console.log("DisplayViewport{valid=true, displayId=0, orientation=0, logicalFrame=Rect(0, 0 - 100, 200)}");
  process.exit(0);
}
const prelude = [
  'input() { printf "%s\\\\n" "$*" >> ' + ${JSON.stringify(log)} + '; }',
  'read() {',
  '  if [ "$1" = "-t" ]; then',
  '    shift 2',
  '    if [ "\${FAKE_READ_MODE:-timeout}" = "cancel" ]; then',
  '      IFS= command read -r "$1"',
  '      return $?',
  '    fi',
  '    return 1',
  '  fi',
  '  IFS= command read -r "$@"',
  '}',
].join("\\n");
const child = spawn("/bin/sh", ["-c", prelude + "\\n" + command], { stdio: "inherit" });
child.on("exit", (code) => process.exit(code ?? 1));
`,
      { mode: 0o700 },
    );
    const backend = new AdbInput(script);
    const screen = await backend.screen(
      android,
      undefined,
      new AbortController().signal,
      false,
      "doubletap",
    );
    const active = {
      report: vi.fn(),
      checkBeforeSend: vi.fn(),
    };
    await expect(
      backend.sendPointGesture(android, { action: "doubletap", point, intervalMs: 125 }, screen, {
        deadlineMs,
        signal: new AbortController().signal,
        onSubmit: () => active,
        revalidate: unexpectedRevalidation,
      }),
    ).resolves.toBe("adb");
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["tap 12 34", "tap 12 34"]);

    writeFileSync(log, "");
    vi.stubEnv("FAKE_READ_MODE", "cancel");
    onTestFinished(() => {
      vi.unstubAllEnvs();
    });
    const controller = new AbortController();
    const cancelError = new RpcProtocolError("LOCK_REQUIRED", "Lock lost");
    const cancelled = backend.sendPointGesture(
      android,
      { action: "doubletap", point, intervalMs: 125 },
      screen,
      {
        deadlineMs,
        signal: controller.signal,
        onSubmit: () => ({
          report: (progress) => {
            if ("completedTaps" in progress && progress.completedTaps === 1) {
              controller.abort(cancelError);
            }
          },
          checkBeforeSend: vi.fn(),
        }),
        revalidate: unexpectedRevalidation,
      },
    );
    await expect(cancelled).rejects.toBe(cancelError);
    expect(readFileSync(log, "utf8").trim().split("\n")).toEqual(["tap 12 34"]);
  },
);
