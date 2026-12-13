import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { AdbBackend } from "./adb-backend.ts";
import { AppLink } from "./app-link.ts";
import { Registry } from "./registry.ts";
import { MUSED_VERSION } from "./server.ts";
import { parseSimulators, SimctlBackend } from "./simctl-backend.ts";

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
  const link = new AppLink(new AdbBackend(join(tmpdir(), randomUUID())), registry, {
    daemonVersion: MUSED_VERSION,
    simulators,
  });
  onTestFinished(() => link.stop());
  await link.start();
  const devices = await simulators.listDevices();
  await Promise.all([link.refreshDevices(), link.scanApps()]);
  expect(registry.listDevices()).toEqual(devices);
});
