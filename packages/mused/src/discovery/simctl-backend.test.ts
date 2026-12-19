import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  isSessionHelloParams,
  PROTOCOL_VERSION,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { expect, it } from "vitest";
import { MUSED_VERSION } from "../client.ts";
import { AppLink, resolveSession } from "../session/app-link.ts";
import { Registry } from "../session/registry.ts";
import { AdbBackend } from "./adb-backend.ts";
import { parseRunningApps, parseSimulators, SimctlBackend } from "./simctl-backend.ts";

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
  const devices = await simulators.listDevices();
  await Promise.all([link.refreshDevices(), link.refreshDevices()]);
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
  await expect(resolveSession(incompatible, simulators, registry)).resolves.toMatchObject({
    code: "PROTOCOL_MISMATCH",
    expectedProtocol: PROTOCOL_VERSION,
  });
  await expect(resolveSession(hello, simulators, registry)).resolves.toMatchObject({
    code: "NOT_FOUND",
  });
  const socket = { deviceId: "emulator-5554", socketName: "mobileuse_56272", pid: 56272 };
  await expect(resolveSession(hello, socket, registry)).resolves.toMatchObject({
    code: "INVALID_ARGS",
  });
  const android: SessionHelloParams = {
    ...hello,
    sdk: { ...hello.sdk, platform: "android" },
    device: { model: "Pixel 8", osVersion: "15" },
  };
  await expect(resolveSession(android, socket, registry)).resolves.toBe(socket.deviceId);
  await expect(resolveSession(android, simulators, registry)).resolves.toMatchObject({
    code: "NOT_FOUND",
  });
});
