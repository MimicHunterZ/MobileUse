import { beforeAll, expect, it } from "vitest";
import { APP_ID, adb, device, installDemo } from "./demo.ts";
import { callbacks, setup, stopDemoAndCheckSystem, submitDraft } from "./log-fixture.ts";

beforeAll(() => {
  expect(adb(device, "shell", "getprop", "ro.build.version.sdk").trim()).toBe("37");
  installDemo();
}, 600_000);

it("retains the Demo's AndroidRuntime crash and related system_server events", async () => {
  const { cli, pid } = await setup();
  const { after, sessionId, entries } = submitDraft(cli, pid);

  const beforeCrash = stopDemoAndCheckSystem(cli, pid, "crash");
  const fatal = cli(
    "logs",
    "--after",
    beforeCrash,
    "--tag",
    "AndroidRuntime",
    "--text",
    "FATAL EXCEPTION",
    "--wait",
    "5s",
  );
  expect(fatal.entries).toMatchObject([
    {
      source: "app",
      appId: APP_ID,
      pid,
      sessionId,
      buffer: "crash",
      nativeLevel: "E",
      level: "error",
      message: expect.stringContaining(`FATAL EXCEPTION: main\nProcess: ${APP_ID}, PID: ${pid}\n`),
    },
  ]);
  const raw = adb(
    device,
    "logcat",
    "-b",
    "crash",
    "-d",
    "-v",
    "raw",
    `--pid=${pid}`,
    "-s",
    "AndroidRuntime:E",
  );
  expect(raw).toContain(fatal.entries[0].message);
  await expect
    .poll(() => cli("logs", ...after, ...callbacks), { timeout: 10000 })
    .toMatchObject({
      state: "disconnected",
      entries,
    });
});
