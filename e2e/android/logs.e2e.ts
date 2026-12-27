import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { createMobileUse, type MobileUse, ROOT } from "../shared/cli.ts";
import { checkHistory, history } from "../shared/logs.ts";
import { adb, device } from "./device.ts";

const app = "io.github.mimichunterz.mobileuse.demo.logs";
const shell = (...args: string[]) => adb(device, "shell", ...args).trim();
const native = (tag: string) => adb(device, "logcat", "-d", "-v", "raw", "-s", tag);
let cli: MobileUse;
beforeAll(() => {
  execFileSync("./gradlew", [":demo-app:assembleLogs"], {
    cwd: join(ROOT, "sdk/android"),
    stdio: "inherit",
  });
  adb(
    device,
    "install",
    "-r",
    join(ROOT, "demos/android/build/outputs/apk/logs/demo-app-logs.apk"),
  );
  cli = createMobileUse({ android: { device, app } });
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
});
afterEach(() => {
  shell("am", "force-stop", app);
});
afterAll(() => cli?.close());

it("reads an uninstrumented application, its worker and system records without opening an SDK session", async () => {
  shell(
    "am",
    "start",
    "-W",
    "-S",
    "-n",
    `${app}/io.github.mimichunterz.mobileuse.demo.LogActivity`,
    "--ez",
    "worker",
    "true",
  );
  const pid = Number(shell("pidof", app));
  const name = `${app}:worker`;
  await expect.poll(() => shell("pidof", name)).toMatch(/^\d+$/);
  const worker = Number(shell("pidof", name));
  expect(native("Worker:I")).toContain(`Worker-${worker}`);
  expect(history(cli, "--app", app, "--process", name, "--text", `Worker-${worker}`)).toMatchObject(
    [{ pid: worker, process: name, app }],
  );
  expect(history(cli, "--process", "system_server", "--since", "2m").length).toBeGreaterThan(0);
  shell("am", "force-stop", app);
  await expect.poll(() => shell(`pidof ${app} || true`)).toBe("");
  const row = checkHistory(cli, app, pid);
  expect(row).toMatchObject({
    source: "logcat",
    buffer: "main",
    nativeLevel: "E",
    uid: expect.any(Number),
  });
  expect(native("Auth:E")).toContain(row?.message);
  expect(shell(`pidof ${app} || true`)).toBe("");
  const denied = cli.raw("logs", "-l", "wrong");
  expect(denied).toMatchObject({ code: 4, stdout: "" });
  expect(JSON.parse(denied.stderr).error.code).toBe("LOCK_REQUIRED");
});

function failNextStart() {
  shell("run-as", app, "mkdir", "-p", "files");
  shell("run-as", app, "touch", "files/crash");
}

it("keeps the startup failure in the crash buffer after process exit", async () => {
  const previous = native("AndroidRuntime:E");
  failNextStart();
  shell("am", "start", "-S", "-n", `${app}/io.github.mimichunterz.mobileuse.demo.LogActivity`);
  await expect
    .poll(() => native("AndroidRuntime:E").slice(previous.length), { timeout: 15000 })
    .toContain("startup failure");
  const failure = native("AndroidRuntime:E").slice(previous.length);
  const token = failure.match(/Console-\d+ startup failure/)?.[0];
  if (!token) throw new Error("Missing crash token");
  const rows = history(cli, "--app", app, "--tag", "AndroidRuntime", "--text", token);
  expect(rows).toMatchObject([
    {
      source: "logcat",
      level: "error",
      buffer: "crash",
      message: expect.stringContaining("FATAL EXCEPTION"),
    },
  ]);
  expect(failure).toContain(rows[0]?.message);
});
