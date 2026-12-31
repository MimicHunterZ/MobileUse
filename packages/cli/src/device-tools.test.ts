import { execFile } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  type DeviceDiscoveryBackend,
  MobileUseDaemonServer,
  resolveMobileUsePaths,
} from "@mimichunterz/mobileuse-daemon";
import { LOGS_DELIVER, type Point, SdkMethod } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";

const run = promisify(execFile);
const bin = join(import.meta.dirname, "../dist/bin.mjs");

function logcat(pid: number, uid: number, message: string) {
  const body = Buffer.from(`\x04Shop\0${message}\0`);
  const header = Buffer.alloc(28);
  header.writeUInt16LE(body.length);
  header.writeUInt16LE(header.length, 2);
  header.writeUInt32LE(pid, 4);
  header.writeUInt32LE(uid, 24);
  return Buffer.concat([header, body]);
}

function deviceBackend() {
  const submitted: [string, string, Point?][] = [];
  let disconnect: () => void;
  const backend: DeviceDiscoveryBackend = {
    watchDevices(publish) {
      disconnect = () => publish([]);
      publish([
        {
          id: "device",
          platform: "android",
          model: "Pixel",
          osVersion: "15",
          state: "online",
          transportId: "1",
        },
      ]);
      return { close() {} };
    },
    listAppSockets: vi.fn(async () => []),
    openForward: vi.fn(async () => {
      throw new Error("Unexpected SDK connection");
    }),
    async drainForwards() {},
    input: {
      platform: "android",
      quantize: (point) => point,
      async screen() {
        return { width: 1080, height: 2400, rotation: 0 };
      },
      async sendPointGesture(device, gesture, _screen, options) {
        await options.revalidate();
        options.onSubmit().checkBeforeSend();
        submitted.push([device.id, gesture.action, gesture.point]);
        return "adb";
      },
      async sendTracks(device, gesture, _screen, options) {
        await options.revalidate();
        options.onSubmit().checkBeforeSend();
        submitted.push([device.id, gesture.action]);
        return { via: "adb", actualDurationMs: gesture.plannedDurationMs };
      },
      async prepareKey(device, key) {
        return async (options) => {
          options.onSubmit().checkBeforeSend();
          submitted.push([device.id, key]);
          return "adb";
        };
      },
    },
  };
  return { backend, submitted, disconnect: () => disconnect() };
}

it("runs the bundled CLI against a device without SDK sessions", async () => {
  const home = mkdtempSync(join(tmpdir(), "mu-device-"));
  vi.stubEnv("PATH", home);
  vi.stubEnv("MOBILEUSE_HOME", home);
  const requests = vi.spyOn(RpcConnection.prototype, "startRequest");
  const events = vi.spyOn(RpcConnection.prototype, "sendEvent");
  const { backend, submitted, disconnect } = deviceBackend();
  const daemon = new MobileUseDaemonServer({ paths: resolveMobileUsePaths(home), backend });
  onTestFinished(async () => {
    await daemon.stop();
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });
  writeFileSync(
    join(home, "logs"),
    Buffer.concat([
      logcat(10, 10001, "first"),
      logcat(11, 10001, "second\nline"),
      logcat(12, 10001, "wrong PID"),
      logcat(10, 10002, "other app"),
    ]),
  );
  writeFileSync(
    join(home, "adb"),
    `#!/bin/sh
[ "$1 $2 $3 $4" = "-t 1 shell -T" ] || exit 1
case "$5" in
  *"toybox ps"*) echo "package:com.shop uid:10001" ;;
  "exec logcat -B -d") /bin/cat "$MOBILEUSE_HOME/logs" ;;
  "exec logcat -B -T 1") /bin/cat "$MOBILEUSE_HOME/logs"; exec /bin/sleep 30 ;;
  *) exit 1 ;;
esac
`,
    { mode: 0o700 },
  );
  await daemon.start();
  let lock: string | undefined;
  let app: string | undefined;
  const cli = (...args: string[]) =>
    run(process.execPath, [bin, ...args], {
      env: { MOBILEUSE_HOME: home, MOBILEUSE_LOCK: lock, MOBILEUSE_APP: app, PATH: home },
      timeout: 7000,
    });
  async function success(...args: string[]) {
    const { stdout, stderr } = await cli(...args);
    expect(stderr).toBe("");
    return stdout;
  }

  expect(JSON.parse(await success("devices")).data.devices).toMatchObject([{ id: "device" }]);
  await expect(cli("logs")).rejects.toMatchObject({
    code: 4,
    stdout: "",
    stderr: expect.stringContaining('"LOCK_REQUIRED"'),
  });
  lock = JSON.parse(await success("lock")).data.lockId;
  await expect(cli("logs", "--device", "other")).rejects.toMatchObject({
    code: 2,
    stdout: "",
    stderr: expect.stringContaining('"INVALID_ARGS"'),
  });
  expect(await success("logs", "--app", "com.absent")).toBe("");
  const lines = await success("logs", "--app", "com.shop", "--pid", "10", "--pid", "11");
  expect(lines.endsWith("\n")).toBe(true);
  const rows = lines
    .slice(0, -1)
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(rows).toMatchObject([
    { source: "logcat", app: "com.shop", pid: 10, message: "first" },
    { source: "logcat", app: "com.shop", pid: 11, message: "second\nline" },
  ]);
  const tap = JSON.parse(await success("tap", "100,200", "--format", "json"));
  expect(tap.data).toEqual({
    deviceId: "device",
    via: "adb",
    delivery: "sent",
    point: { x: 100, y: 200 },
  });
  const tracks = "[[[0,100,200],[100,200,300]]]";
  const gesture = JSON.parse(await success("gesture", tracks, "--format", "json"));
  expect(gesture.data).toMatchObject({
    delivery: "sent",
    release: "confirmed",
    plannedDurationMs: 100,
  });
  const key = JSON.parse(await success("key", "HOME", "--format", "json"));
  expect(key.data).toEqual({ deviceId: "device", via: "adb", delivery: "sent", key: "HOME" });

  const script = await success(
    "run",
    `
    const records = []
    await mobileuse.logs({ app: "com.shop", pid: [10, 11], onRecord(row) { records.push(row) } })
    let click, message
    await mobileuse.logs({
      app: "com.shop", follow: true, timeout: "3s",
      async onReady() { click = await mobileuse.input.tap("540,1200") },
      onRecord(row) {
        if (!click) throw new Error("Log delivered before the click completed")
        message = row.message
        return false
      }
    })
    const key = await mobileuse.input.key("HOME")
    const gesture = await mobileuse.input.gesture({ tracks: ${tracks} })
    return { records, click, message, key, gesture }
  `,
  );
  expect(JSON.parse(script).data).toMatchObject({
    records: rows,
    click: { delivery: "sent", point: { x: 540, y: 1200 } },
    message: "second\nline",
    key: key.data,
    gesture: gesture.data,
  });
  expect(backend.listAppSockets).not.toHaveBeenCalled();

  const noApp = { code: 3, stdout: expect.stringContaining('"NOT_FOUND"'), stderr: "" };
  await expect(cli("tap", "100,200", "--app", "com.shop")).rejects.toMatchObject(noApp);
  await expect(cli("tap", "@1")).rejects.toMatchObject(noApp);
  app = "com.shop";
  await expect(cli("tap", "100,200")).rejects.toMatchObject(noApp);
  expect(backend.listAppSockets).toHaveBeenCalledTimes(3);
  app = undefined;
  disconnect();
  await expect(cli("logs")).rejects.toMatchObject({
    code: 3,
    stdout: "",
    stderr: expect.stringContaining('"NOT_FOUND"'),
  });
  await expect(cli("tap", "100,200")).rejects.toMatchObject({
    code: 8,
    stdout: expect.stringMatching(/"DISCONNECTED".*"not_sent"/),
    stderr: "",
  });
  expect(submitted).toEqual([
    ["device", "tap", { x: 100, y: 200 }],
    ["device", "gesture"],
    ["device", "HOME"],
    ["device", "tap", { x: 540, y: 1200 }],
    ["device", "HOME"],
    ["device", "gesture"],
  ]);
  expect(backend.openForward).not.toHaveBeenCalled();
  expect(events).not.toHaveBeenCalled();
  const methods = requests.mock.calls.map(([method]) => method);
  expect(methods).toContain(LOGS_DELIVER);
  expect(methods).not.toContain(SdkMethod.UI_GET_TREE);
}, 15000);
