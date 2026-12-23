import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isSessionHelloParams,
  PROTOCOL_VERSION,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import { MUSED_VERSION } from "../client.ts";
import { AppLink, resolveSession } from "../session/app-link.ts";
import { Registry } from "../session/registry.ts";
import { AdbBackend } from "./adb-backend.ts";
import { parseRunningApps, parseSimulators, SimctlBackend } from "./simctl-backend.ts";

function stubXcrun() {
  const dir = mkdtempSync(join(tmpdir(), "muse-xcrun-"));
  vi.stubEnv("PATH", dir);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    dir,
    write: (script: string) =>
      writeFileSync(join(dir, "xcrun"), `#!/bin/sh\n${script}\n`, { mode: 0o700 }),
  };
}

const runtime = { identifier: "iOS", platform: "iOS", version: "16.0" };
const booted = { name: "Sim", state: "Booted", udid: "A", deviceTypeIdentifier: "unknown" };
const listing = { devicetypes: [], runtimes: [runtime], devices: { iOS: [booted] } };

it("allows absent runtime groups and falls back to the name for unknown device types", () => {
  expect(parseSimulators(JSON.stringify({ ...listing, devices: {} }))).toEqual([]);
  expect(parseSimulators(JSON.stringify(listing))).toMatchObject([{ id: "A", model: "Sim" }]);
});

it.each([
  { devices: { iOS: null } },
  { devices: { iOS: [null] } },
  { devices: { iOS: [{ ...booted, udid: " " }] } },
  { devices: { iOS: [{ ...booted, state: null }] } },
  { devices: { iOS: [{ ...booted, name: 123 }] } },
  { runtimes: [{ ...runtime, version: 16 }] },
  { runtimes: [{ ...runtime, platform: null }] },
  { devicetypes: [{ identifier: "unknown", name: 123 }] },
])("rejects malformed simctl fields %j", (fields) => {
  expect(() => parseSimulators(JSON.stringify({ ...listing, ...fields }))).toThrow(/simctl/);
});

it.skipIf(process.platform === "win32")(
  "publishes devices and retains input clients only after a complete scan, including tool loss",
  async () => {
    const { write: xcrun } = stubXcrun();
    const { signal } = new AbortController();
    const registry = new Registry();
    const simulators = new SimctlBackend();
    const retain = vi.spyOn(simulators.input, "retainDevices");
    const link = new AppLink(new AdbBackend("adb", join(tmpdir(), randomUUID())), registry, {
      daemonVersion: MUSED_VERSION,
      simulators,
    });
    onTestFinished(() => link.stop());
    xcrun(`echo '${JSON.stringify(listing)}'`);
    await link.refreshDevices(undefined, signal);
    const original = registry.listDevices();
    expect(original).toMatchObject([{ id: "A" }]);
    expect(retain).toHaveBeenCalledWith(original);

    const devices = {
      iOS: [
        { ...booted, udid: "B" },
        { ...booted, udid: undefined },
      ],
    };
    xcrun(`echo '${JSON.stringify({ ...listing, devices })}'`);
    await expect(link.refreshDevices(undefined, signal)).rejects.toThrow(/udid/);
    expect(registry.listDevices()).toEqual(original);
    expect(retain).toHaveBeenCalledTimes(1);

    xcrun("exit 72");
    await link.refreshDevices(undefined, signal);
    expect(registry.listDevices()).toEqual([]);
    expect(retain).toHaveBeenLastCalledWith([]);
  },
);

it.skipIf(process.platform === "win32")(
  "shares only pending process queries per simulator and retries after failure",
  async () => {
    const { write: xcrun } = stubXcrun();
    const { signal } = new AbortController();
    const backend = new SimctlBackend();
    xcrun("exit 1");
    const first = backend.listRunningApps("A", signal);
    expectTypeOf(first).toEqualTypeOf<Promise<ReadonlyMap<number, string>>>();
    await Promise.all(
      [first, backend.listRunningApps("A", signal)].map((request) =>
        expect(request).rejects.toMatchObject({ code: 1 }),
      ),
    );

    xcrun(`echo "123 0 UIKitApplication:com.app.$3[5006]"`);
    const a = backend.listRunningApps("A", signal);
    const b = backend.listRunningApps("B", signal);
    const [firstA, firstB, sharedA] = await Promise.all([
      a,
      b,
      backend.listRunningApps("A", signal),
    ]);
    expect(firstA).toBe(sharedA);
    expect(firstA.get(123)).toBe("com.app.A");
    expect(firstB.get(123)).toBe("com.app.B");
    xcrun("echo '456 0 UIKitApplication:com.app.new[5006]'");
    expect((await backend.listRunningApps("A", signal)).get(456)).toBe("com.app.new");
  },
);

// The child publishes its PID only after installing the signal handler.
function waitForChild(dir: string, key: string) {
  const marker = join(dir, `xcrun.${key}`);
  const ready = Promise.withResolvers<number>();
  const watcher = watch(dir, () => {
    if (!existsSync(marker)) return;
    watcher.close();
    ready.resolve(Number(readFileSync(marker, "utf8")));
  });
  onTestFinished(() => watcher.close());
  return ready.promise;
}

it.skipIf(process.platform === "win32")(
  "retries after the last waiter leaves and reaps cancelled and active scans on stop",
  async () => {
    const { dir, write } = stubXcrun();
    const backend = new SimctlBackend();
    onTestFinished(() => backend.stop());
    write(`key="$2"
if [ "$2" = spawn ]; then key="$3"; fi
if [ -f "$0.$key" ]; then
  echo '123 0 UIKitApplication:com.app.retry[5006]'
  exit 0
fi
trap '' TERM
echo "$$" > "$0.$key.tmp"
/bin/mv "$0.$key.tmp" "$0.$key"
exec /bin/sleep 30`);
    const one = new AbortController();
    const two = new AbortController();
    const { signal } = new AbortController();
    const started = waitForChild(dir, "A");
    const first = backend.listRunningApps("A", one.signal);
    const second = backend.listRunningApps("A", two.signal);
    const pid = await started;
    one.abort();
    await expect(first).rejects.toBe(one.signal.reason);
    expect(process.kill(pid, 0)).toBe(true);
    two.abort();
    const retry = backend.listRunningApps("A", signal);
    await expect(second).rejects.toBe(two.signal.reason);
    expect((await retry).get(123)).toBe("com.app.retry");

    const children = Promise.all([waitForChild(dir, "B"), waitForChild(dir, "list")]);
    const scans = Promise.allSettled([
      backend.listRunningApps("B", signal),
      backend.listDevices(signal),
    ]);
    const active = await children;
    await backend.stop();
    expect((await scans).map((result) => result.status)).toEqual(["rejected", "rejected"]);
    for (const child of [pid, ...active]) {
      expect(() => process.kill(child, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
  },
);

it("lists booted iOS devices by UDID, runtime version and model, independent of custom names", () => {
  const device = {
    name: "MobileUse-iOS16",
    deviceTypeIdentifier: "com.apple.CoreSimulator.SimDeviceType.iPhone-14-Pro",
    state: "Booted",
  };
  const listing = JSON.stringify({
    devicetypes: [{ identifier: device.deviceTypeIdentifier, name: "iPhone 14 Pro" }],
    runtimes: [
      { identifier: "iOS-16-0", platform: "iOS", version: "16.0" },
      { identifier: "iOS-26-5", platform: "iOS", version: "26.5" },
      { identifier: "tvOS-26-5", platform: "tvOS", version: "26.5" },
    ],
    devices: {
      "iOS-16-0": [
        { ...device, udid: "A" },
        { ...device, udid: "B", state: "Shutdown" },
      ],
      "iOS-26-5": [{ ...device, udid: "C" }],
      "tvOS-26-5": [{ ...device, udid: "D" }],
    },
  });
  expect(parseSimulators(listing)).toEqual([
    { id: "A", platform: "ios", model: "iPhone 14 Pro", osVersion: "16.0", state: "online" },
    { id: "C", platform: "ios", model: "iPhone 14 Pro", osVersion: "26.5", state: "online" },
  ]);
});

it("preserves simulator discovery when adb is not installed", async ({ onTestFinished }) => {
  const { signal } = new AbortController();
  const registry = new Registry();
  const simulators = new SimctlBackend();
  const link = new AppLink(
    new AdbBackend(join(tmpdir(), randomUUID()), join(tmpdir(), randomUUID())),
    registry,
    {
      daemonVersion: MUSED_VERSION,
      simulators,
    },
  );
  onTestFinished(() => link.stop());
  await link.start();
  const devices = await simulators.listDevices(signal);
  await Promise.all([
    link.refreshDevices(undefined, signal),
    link.refreshDevices(undefined, signal),
  ]);
  expect(registry.listDevices()).toEqual(devices);
});

it("recognizes the running bundle and PID in simulator launch services", () => {
  const apps = parseRunningApps(
    [
      "PID\tStatus\tLabel",
      "56272\t0\tUIKitApplication:io.github.mimichunterz.mobileuse.uikit[5006][rb-legacy]",
      "-\t0\tUIKitApplication:com.example.inactive[1234][rb-legacy]",
      "56289\t0\tcom.apple.SomeService",
    ].join("\n"),
  );
  expect([...apps]).toEqual([[56272, "io.github.mimichunterz.mobileuse.uikit"]]);
});

it("checks protocol and device ownership before accepting an SDK session", async () => {
  const { signal } = new AbortController();
  const registry = new Registry();
  const simulators = new SimctlBackend();
  const hello: SessionHelloParams = {
    protocol: PROTOCOL_VERSION,
    sdk: { version: "0.1.0", platform: "ios" },
    app: {
      id: "io.github.mimichunterz.mobileuse.uikit",
      name: "UIKit",
      version: "1.0",
      pid: 56272,
    },
    device: {
      simulatorUdid: "B5F4FD8C-53CB-4A21-847A-3FEE8F597042",
      model: "iPhone 14 Pro",
      osVersion: "16.0",
    },
    screen: { width: 393, height: 852, unit: "pt", scale: 3, rotation: 0 },
    foreground: true,
    modules: [],
  };
  expect(isSessionHelloParams(hello)).toBe(true);
  const incompatible = { ...hello, protocol: PROTOCOL_VERSION + 1 };
  expect(isSessionHelloParams(incompatible)).toBe(true);
  await expect(resolveSession(incompatible, simulators, registry, signal)).resolves.toMatchObject({
    code: "PROTOCOL_MISMATCH",
    expectedProtocol: PROTOCOL_VERSION,
  });
  await expect(resolveSession(hello, simulators, registry, signal)).resolves.toMatchObject({
    code: "NOT_FOUND",
  });
  const socket = { deviceId: "emulator-5554", socketName: "mobileuse_56272", pid: 56272 };
  await expect(resolveSession(hello, socket, registry, signal)).resolves.toMatchObject({
    code: "INVALID_ARGS",
  });
  const android: SessionHelloParams = {
    ...hello,
    sdk: { ...hello.sdk, platform: "android" },
    device: { model: "Pixel 8", osVersion: "15" },
  };
  await expect(resolveSession(android, socket, registry, signal)).resolves.toBe(socket.deviceId);
  await expect(resolveSession(android, simulators, registry, signal)).resolves.toMatchObject({
    code: "NOT_FOUND",
  });
});
