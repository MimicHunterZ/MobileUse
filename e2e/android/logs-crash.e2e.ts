import { randomUUID } from "node:crypto";
import { LOGS_PROBE_TAG } from "@mimichunterz/mobileuse-protocol";
import { beforeAll, expect, it } from "vitest";
import { relock } from "../shared/eval.ts";
import { APP_ID, adb, device, installDemo } from "./demo.ts";
import {
  callbacks,
  launchSecondary,
  secondaryProcess,
  setup,
  stopDemoAndCheckSystem,
  submitDraft,
} from "./log-fixture.ts";

beforeAll(() => {
  expect(adb(device, "shell", "getprop", "ro.build.version.sdk").trim()).toBe("37");
  installDemo();
}, 600_000);

it("keeps cached logs readable and retries a filtered device marker without replacing the lock", async () => {
  const { cli, pid } = await setup("--ttl", "6s");
  const key = `log.tag.${LOGS_PROBE_TAG}`;
  const original = adb(device, "shell", "getprop", key).trim();
  const id = randomUUID();
  const args = ["--scope", "all", "--tag", "Boundary", "--text", id, "--timeout", "2s"];
  try {
    adb(device, "shell", "setprop", key, "W");
    adb(device, "shell", "log", "-p", "e", "-t", "Boundary", id);
    expect(adb(device, "logcat", "-d", "-v", "raw", "-s", "Boundary:E")).toContain(id);
    const pending = cli("logs", ...args, "--wait", "10s");
    expect(pending.entries).toMatchObject([
      { tag: "Boundary", message: expect.stringContaining(id) },
    ]);
    expect(pending.gaps).toContainEqual(expect.objectContaining({ reason: "unconfirmed" }));
    const result = cli.raw("logs", "--clear", "--timeout", "1s");
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, error: { code: "TIMEOUT" } });
    const secondary = launchSecondary();
    const startup = cli(
      "logs",
      "--scope",
      "all",
      "--after",
      pending.endCursor,
      "--timeout",
      "1s",
      "--wait",
      "3s",
      "--filter",
      `process=:${secondaryProcess} tag:MobileUseTransport`,
      "--text",
      `Listening on localabstract:mobileuse_${secondary}`,
    );
    expect(startup.entries).toMatchObject([{ pid: secondary, process: secondaryProcess }]);
    adb(device, "shell", "setprop", key, "I");
    expect(cli("logs", ...args)).toMatchObject({ state: "active", entries: pending.entries });
    expect(cli("logs", ...args, "--after", pending.endCursor).entries).toEqual([]);
    expect(cli("logs", "--mark", "--app", `${APP_ID}:${pid}`).state).toBe("active");
    cli("logs", "--clear");
    expect(cli("logs", ...args).entries).toEqual([]);
  } finally {
    adb(device, "shell", "setprop", key, `'${original.replaceAll("'", "'\\''")}'`);
  }
});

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
  relock(cli, device);
  const history = cli(
    "logs",
    "--scope",
    "all",
    "--filter",
    `is:crash & is:stacktrace & package:mine & message:"Process: ${APP_ID}, PID: ${pid}"`,
    "--project-apps",
    APP_ID,
  );
  expect(history.entries).toContainEqual(
    expect.objectContaining({ pid, message: fatal.entries[0].message }),
  );
  expect(history.entries[0]).not.toHaveProperty("sessionId");
});
