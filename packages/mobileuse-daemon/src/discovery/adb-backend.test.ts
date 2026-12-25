import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, expectTypeOf, it, onTestFinished, vi } from "vitest";
import { AdbBackend, type DeviceDiscoveryBackend } from "./adb-backend.ts";
import type { AndroidDevice } from "./device.ts";

function fakeAdb(body: string) {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-discovery-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const path = join(home, "adb");
  writeFileSync(path, `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  return { backend: new AdbBackend(path, home), home };
}

function frame(transport: string) {
  const payload = `demo device transport_id:${transport}\n`;
  return Buffer.byteLength(payload).toString(16).padStart(4, "0") + payload;
}

it("requires synchronous device publication on both backend types", () => {
  type AsyncListener = (devices: AndroidDevice[]) => Promise<void>;
  expectTypeOf<AsyncListener>().not.toExtend<
    Parameters<DeviceDiscoveryBackend["watchDevices"]>[0]
  >();
  expectTypeOf<AsyncListener>().not.toExtend<Parameters<AdbBackend["watchDevices"]>[0]>();
});

it.skipIf(process.platform === "win32")(
  "reads OS versions once per connection and rechecks a reused serial without a removal frame",
  async () => {
    const frames = ["7", "7", "8"].map(frame).join("");
    const { backend, home } = fakeAdb(`
if [ "$1" = "track-devices" ]; then
  printf '%s' '${frames}'
else
  echo "$@" >> "$0.log"
  case "$2" in
    7|demo) echo 15 ;;
    8) echo 16 ;;
  esac
fi`);
    const versions: string[] = [];
    const done = Promise.withResolvers<void>();
    const watch = backend.watchDevices(([device]) => {
      if (device) versions.push(device.osVersion);
      if (versions.length === 3) done.resolve();
    });
    onTestFinished(() => watch.close());
    await done.promise;
    expect(versions).toEqual(["15", "15", "16"]);
    expect(readFileSync(join(home, "adb.log"), "utf8").trim().split("\n")).toEqual([
      "-t 7 shell getprop ro.build.version.release",
      "-t 8 shell getprop ro.build.version.release",
    ]);
  },
);

it.skipIf(process.platform === "win32")(
  "reports a failed publication and continues with the next device frame",
  async () => {
    const { backend } = fakeAdb("printf '00000000'");
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    onTestFinished(() => stderr.mockRestore());
    const done = Promise.withResolvers<void>();
    let published = 0;
    const watch = backend.watchDevices(() => {
      if (++published === 1) throw new Error("test publication failed");
      done.resolve();
    });
    onTestFinished(() => watch.close());
    await done.promise;
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining("test publication failed"));
  },
);

it.skipIf(process.platform === "win32")(
  "discovers only complete abstract socket names with canonical positive Android PIDs",
  async () => {
    const names = [
      "@mobileuse_42",
      "@mobileuse_42",
      "@mobileuse_7-extra",
      "@mobileuse_7.1",
      "@mobileuse_0",
      "@mobileuse_01",
      "@mobileuse_2147483648",
      "@mobileuse_999999999999999999999",
      "/tmp/prefix@mobileuse_8",
      "/tmp/with spaces @mobileuse_9",
      "@mobileuse_123",
    ];
    const rows = names.map((name) => `00000000: 00000002 00000000 00010000 0001 01 999 ${name}`);
    const { backend } = fakeAdb(`printf '%s' '${rows.join("\r\n")}'`);
    expect(await backend.listAppSockets("demo")).toEqual([
      { deviceId: "demo", socketName: "mobileuse_42", pid: 42 },
      { deviceId: "demo", socketName: "mobileuse_123", pid: 123 },
    ]);
  },
);
