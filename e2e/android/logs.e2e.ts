import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { createMobileUse, type MobileUse, ROOT } from "../shared/cli.ts";
import {
  checkCleanup,
  checkClosedLaunchPipe,
  checkHistory,
  checkLogUnlock,
  history,
  listen,
} from "../shared/logs.ts";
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
  // API 24 can resume the parent activity while its foreground worker is being stopped.
  shell("input", "keyevent", "HOME");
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

it("streams only new application callbacks while the same lock sends input", async () => {
  shell(
    "am",
    "start",
    "-W",
    "-S",
    "-n",
    `${app}/io.github.mimichunterz.mobileuse.demo.LogActivity`,
  );
  const pid = Number(shell("pidof", app));
  const token = `Console-${pid}`;
  expect(native("Login:I")).toContain(`${token} info`);
  const trial = listen(cli, "--app", app, "--tag", "Login", "--text", token, "--since", "1m");
  await trial.ready();
  expect(cli("tap", "240,540")).toMatchObject({ delivery: "sent" });
  await expect
    .poll(() => trial.records, { timeout: 5000 })
    .toMatchObject([{ app, pid, tag: "Login", message: `${token} tap` }]);
  expect(native("Login:I")).toContain(`${token} tap`);
  trial.child.kill();
  await trial.closed;
  const code = `let value;await mobileuse.logs({app:"${app}",tag:"Login",follow:true,onReady:()=>mobileuse.input.tap({x:240,y:540}),onRecord(row){value=row.message;return false}});return value`;
  expect(cli("run", code)).toBe(`${token} tap`);
});

it("stops a script log batch when a second CLI process releases the lock", () =>
  checkLogUnlock(cli));

it("reaps device logcat for busy or idle timeouts, cancellation, pipe closure and unlock", async () => {
  await checkCleanup(
    cli,
    device,
    () =>
      shell("toybox", "ps", "-A", "-o", "PID,ARGS")
        .split("\n")
        .flatMap((line) => /^\s*(\d+)\s+(?:\S*\/)?logcat -B -T 1\s*$/.exec(line)?.[1] ?? []),
    () => {
      shell("log", "-t", "Traffic", "busy");
    },
  );
});

const start = ["--app", app, "--launch"];
const pidOf = () => shell(`pidof ${app} || true`);

it("launches only after readiness and leaves both new and existing processes running", async () => {
  expect(pidOf()).toBe("");
  const stopped = cli(
    "run",
    `await mobileuse.logs({app:"${app}",follow:true,launch:true,onReady(){return false},onRecord(){}});return true`,
  );
  expect(stopped).toBe(true);
  expect(pidOf()).toBe("");
  checkClosedLaunchPipe(cli, app);
  expect(pidOf()).toBe("");
  const trial = listen(cli, ...start, "--tag", "Login", "--process", app, "--timeout", "30s");
  await trial.ready();
  // During zygote specialization pidof can briefly lose a process it just
  // reported. Keep the PID that also has both onCreate records in Logcat.
  const { pid, messages } = await vi.waitUntil(
    () => {
      const pid = Number(pidOf());
      if (!Number.isSafeInteger(pid) || pid <= 0) return false;
      const messages = [`Console-${pid} info`, `Console-${pid} warning`];
      const log = native("Login:I");
      return messages.every((message) => log.includes(message)) && { pid, messages };
    },
    { timeout: 10000 },
  );
  await expect
    .poll(() => trial.records, { timeout: 5000 })
    .toEqual(
      messages.map((message) => expect.objectContaining({ pid, app, process: app, message })),
    );
  const busy = cli.raw("logs", ...start, "--follow");
  expect(busy).toMatchObject({ code: 4, stdout: "" });
  expect(JSON.parse(busy.stderr).error).toMatchObject({ code: "DEVICE_BUSY", data: { pid } });
  expect(cli("tap", "240,540")).toMatchObject({ delivery: "sent" });
  await expect
    .poll(() => trial.records.at(-1)?.message, { timeout: 5000 })
    .toBe(`Console-${pid} tap`);
  trial.child.kill();
  await trial.closed;
  expect(Number(pidOf())).toBe(pid);
});

it("preserves another activity started during readiness", async () => {
  const component = `${app}/io.github.mimichunterz.mobileuse.demo.MainActivity`;
  const code = `
    const { execFileSync } = await import("node:child_process")
    try {
      await mobileuse.logs({
        app:"${app}", follow:true, launch:true, tag:"Login", onRecord(){return false},
        onReady(){
          execFileSync("adb", ["-s", "${device}", "shell", "-T", "am start -n ${component}"])
        }
      })
    } catch (error) { return error.code }
  `;
  expect(cli("run", code)).toBe("DEVICE_BUSY");
  await expect
    .poll(() =>
      shell("dumpsys", "activity", "activities")
        .split("\n")
        .find((line) => /topResumedActivity=|mResumedActivity:/.test(line)),
    )
    .toContain(component);
});

it("submits just one launch when two listeners become ready together", () => {
  const code = `
    const gate = Promise.withResolvers()
    let ready = 0
    async function start() {
      let pid
      try {
        await mobileuse.logs({
          app:"${app}", follow:true, launch:true, tag:"Login", timeout:"5s",
          onReady(){ if (++ready === 2) gate.resolve(); return gate.promise },
          onRecord(row){ pid = row.pid; return false }
        })
        return pid
      } catch (error) { return error.code }
    }
    return Promise.all([start(), start()])
  `;
  const results = cli("run", code);
  const pid = Number(pidOf());
  expect(results).toEqual(expect.arrayContaining([pid, "DEVICE_BUSY"]));
  expect(native("Login:I")).toContain(`Console-${pid} info`);
});

it("streams the crash of a launch that exits before SDK discovery", async () => {
  failNextStart();
  const trial = listen(cli, ...start, "--tag", "AndroidRuntime", "--text", "startup failure");
  await trial.ready();
  await expect
    .poll(() => trial.records, { timeout: 8000 })
    .toMatchObject([
      { app, buffer: "crash", level: "error", message: expect.stringContaining("FATAL EXCEPTION") },
    ]);
  expect(native("AndroidRuntime:E")).toContain(trial.records[0]?.message);
});
