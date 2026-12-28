import { randomUUID } from "node:crypto";
import { cpSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { createMobileUse, type MobileUse } from "../shared/cli.ts";
import { checkCleanup, checkHistory, history, listen } from "../shared/logs.ts";
import { build, device, launch, output, sim } from "./host.ts";

let app: string;
let cli: MobileUse;
beforeAll(() => {
  const host = build("Console", "control");
  app = host.bundle;
  sim("install", device, host.app);
  cli = createMobileUse();
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
});
afterAll(() => cli?.close());

function platform(pid: number) {
  return sim(
    "spawn",
    device,
    "log",
    "show",
    "--style",
    "ndjson",
    "--last",
    "2m",
    "--predicate",
    `processID == ${pid} AND subsystem == "org.example.console"`,
  );
}

it("identifies a terminated no-SDK host and preserves its category and sender", async () => {
  const pid = launch(device, app, []);
  await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(`Console-${pid} error`);
  sim("terminate", device, app);
  const recent = ["--since", "2m", "--timeout", "90s"];
  const rows = history(cli, ...recent, "--process", "Host", "--process", "SpringBoard");
  expect(new Set(rows.map((event) => event.process))).toEqual(new Set(["Host", "SpringBoard"]));
  expect(history(cli, ...recent, "--process", "Board", "--process", 'Host"\\')).toEqual([]);
  const row = checkHistory(cli, app, pid, "90s");
  expect(
    history(cli, "--app", app, "--text", `Console-${pid} error`, "--timeout", "90s"),
  ).toContainEqual(row);
  expect(row).toMatchObject({
    source: "oslog",
    nativeLevel: "Error",
    category: "Auth",
    subsystem: "org.example.console",
    process: "Host",
    library: "Host",
  });
  expect(platform(pid)).toContain(JSON.stringify(row?.message));
  expect(
    history(cli, ...recent, "--app", "org.example.console", "--text", `Console-${pid}`),
  ).toEqual([]);
}, 300_000);

it("separates historical identities when two bundles share the same executable", async () => {
  const source = build("Console", "release").app;
  const prefix = `${app}.${randomUUID().toLowerCase()}`;
  const first = `${prefix}.a`;
  const second = `${prefix}.b`;
  const installed = new Set<string>();
  onTestFinished(() => {
    for (const id of installed) sim("uninstall", device, id);
  });
  function install(id: string, name: string) {
    const copy = join(cli.home, id, name);
    cpSync(source, copy, { recursive: true });
    output("plutil", "-replace", "CFBundleIdentifier", "-string", id, join(copy, "Info.plist"));
    output("codesign", "--force", "--sign", "-", copy);
    sim("install", device, copy);
    installed.add(id);
  }
  async function start(id: string) {
    const pid = launch(device, id, []);
    await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(`Console-${pid} error`);
    return pid;
  }
  // Keep the original launch in scope through all installs and archive scans.
  const started = Date.now();
  const filters = (pid: number) => [
    "--timeout",
    "90s",
    "--since",
    `${Date.now() - started + 30_000}ms`,
    "--tag",
    "Auth",
    "--text",
    `Console-${pid} error`,
  ];
  install(first, "Console.app");
  const old = await start(first);
  install(second, "Console.app");
  sim("uninstall", device, first);
  installed.delete(first);
  expect(history(cli, "--app", second, ...filters(old))).toEqual([]);
  const removed = history(cli, "--app", first, ...filters(old));
  expect(removed).toMatchObject([{ app: first, pid: old }]);
  expect(history(cli, "--app", first, "--pid", String(old), ...filters(old))).toEqual(removed);
  expect(history(cli, "--pid", String(old), ...filters(old))).toEqual(removed);

  const b = await start(second);
  const both = history(
    cli,
    "--app",
    first,
    "--app",
    second,
    ...filters(old),
    "--text",
    `Console-${b} error`,
  );
  expect(both).toMatchObject([
    { app: first, pid: old },
    { app: second, pid: b },
  ]);

  install(first, "Renamed.app");
  const a = await start(first);
  expect(history(cli, "--app", first, ...filters(a))).toMatchObject([{ app: first, pid: a }]);
  expect(history(cli, "--app", first, ...filters(b))).toEqual([]);
  expect(history(cli, "--app", second, ...filters(b))).toMatchObject([{ app: second, pid: b }]);
  sim("uninstall", device, second);
  installed.delete(second);
  expect(history(cli, "--app", first, ...filters(old))).toEqual(removed);
  expect(history(cli, "--app", first, ...filters(a))).toMatchObject([{ app: first, pid: a }]);
}, 300_000);

it("delivers the HOME background callback after readiness without replaying startup", async () => {
  const pid = launch(device, app, []);
  try {
    const token = `Console-${pid}`;
    await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(`${token} notice`);
    const trial = listen(cli, "--app", app, "--tag", "Login", "--text", token);
    await trial.ready();
    expect(cli("key", "HOME")).toMatchObject({ delivery: "sent" });
    await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(`${token} background`);
    await expect
      .poll(() => trial.records, { timeout: 5000 })
      .toMatchObject([{ app, pid, tag: "Login", message: `${token} background` }]);
  } finally {
    sim("terminate", device, app);
  }
});

it("attributes the first events from a replacement build installed after readiness", async () => {
  const replacement = build("Console", "release");
  const trial = listen(
    cli,
    "--app",
    app,
    "--tag",
    "Login",
    "--text",
    "Console-",
    "--timeout",
    "30s",
  );
  await trial.ready();
  try {
    sim("install", device, replacement.app);
    const pid = launch(device, app, []);
    const message = `Console-${pid} notice`;
    await expect.poll(() => platform(pid), { timeout: 15000 }).toContain(message);
    await expect
      .poll(() => trial.records, { timeout: 5000 })
      .toContainEqual(expect.objectContaining({ app, pid, message, source: "oslog" }));
  } finally {
    if (running()) sim("terminate", device, app);
    sim("install", device, build("Console", "control").app);
  }
});

it("reaps log stream for busy or idle timeouts, cancellation, pipe closure and unlock", async () => {
  await checkCleanup(cli, device, () =>
    output("ps", "-axo", "pid,command")
      .split("\n")
      .flatMap((line) =>
        line.includes("log stream --style ndjson") ? (line.trim().split(" ")[0] ?? []) : [],
      ),
  );
});

it("stops a history scan when the reader closes before any match", async () => {
  const child = cli.start("logs", "--text", "unmatched-log-history-115", "--timeout", "20s");
  const reading = () =>
    output("ps", "-axo", "command").includes(`simctl spawn ${device} log show --style ndjson`);
  try {
    await expect.poll(() => child.exitCode === 0 || reading(), { timeout: 5000 }).toBe(true);
    child.stdout.destroy();
    await expect.poll(() => child.exitCode, { timeout: 3000 }).toBe(0);
    await expect.poll(reading, { timeout: 5000 }).toBe(false);
  } finally {
    child.kill();
  }
});

it("honors the command deadline when a downstream reader does not drain stdout", async () => {
  // A cold log show may spend several seconds opening the archive.
  // Leave stdout paused and confirm it actually filled the reader's buffer.
  const deadlineMs = 15_000;
  const started = Date.now();
  const child = cli.start("logs", "--timeout", `${deadlineMs}ms`);
  child.stdout.on("readable", () => {});
  let errors = "";
  child.stderr.setEncoding("utf8").on("data", (chunk) => {
    errors += chunk;
  });
  try {
    await expect
      .poll(() => child.stdout.readableLength, { timeout: deadlineMs })
      .toBeGreaterThanOrEqual(child.stdout.readableHighWaterMark);
    await expect.poll(() => child.exitCode, { timeout: deadlineMs + 3000 }).toBe(7);
    expect(Date.now() - started).toBeGreaterThanOrEqual(deadlineMs);
    expect(Date.now() - started).toBeLessThan(deadlineMs + 3000);
    expect(errors).toContain('"TIMEOUT"');
  } finally {
    child.stdout.destroy();
    child.kill();
  }
});

function running() {
  const line = sim("spawn", device, "launchctl", "list")
    .split("\n")
    .find((row) => row.includes(`UIKitApplication:${app}[`));
  return Number(line?.trim().split(/\s+/)[0]) || undefined;
}

function consoles() {
  return output("ps", "-axo", "pid,command")
    .split("\n")
    .filter((row) => row.endsWith("/mobileuse-console"))
    .map((row) => row.trim().split(" ")[0]);
}

function prepareLaunch() {
  if (running()) sim("terminate", device, app);
  onTestFinished(() => {
    if (running()) sim("terminate", device, app);
  });
  return join(sim("get_app_container", device, app, "data"), "tmp");
}

it.each(["cancel", "unlock", "pipe", "timeout"])(
  "keeps both streams writable after %s and drains only until exit",
  async (mode) => {
    const directory = prepareLaunch();
    const baseline = consoles();
    const trial = listen(
      cli,
      "--app",
      app,
      "--launch",
      "--since",
      "1m",
      "--text",
      "Console-",
      "--timeout",
      mode === "timeout" ? "20s" : "45s",
    );
    await trial.ready();
    const pid = await vi.waitUntil(running, { timeout: 15000 });
    const token = `Console-${pid}`;
    const expected = [
      { source: "stdout", message: `${token} Swift 输出`, receivedAt: expect.any(String) },
      { source: "stderr", message: `${token} stderr`, receivedAt: expect.any(String) },
      { source: "oslog", message: `${token} notice`, tag: "Login", timestamp: expect.any(String) },
    ];
    await expect
      .poll(() => trial.records, { timeout: 15000 })
      .toEqual(
        expect.arrayContaining(
          expected.map((row) => expect.objectContaining({ ...row, pid, app })),
        ),
      );
    for (const record of trial.records.filter((row) => row.source !== "oslog")) {
      for (const field of ["timestamp", "tid", "library", "level", "tag"])
        expect(record).not.toHaveProperty(field);
    }
    if (mode === "cancel") {
      const busy = cli.raw("logs", "--app", app, "--launch", "--follow");
      expect(busy).toMatchObject({ code: 4, stdout: "" });
      expect(JSON.parse(busy.stderr).error).toMatchObject({ code: "DEVICE_BUSY", data: { pid } });
      trial.child.kill();
    }
    if (mode === "unlock") cli("unlock");
    if (mode === "pipe") trial.child.stdout.destroy();
    const code = await trial.closed;
    if (mode === "unlock") {
      cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
      expect(code).toBe(4);
    }
    if (mode === "pipe") expect(code).toBe(0);
    if (mode === "timeout") expect(code).toBe(7);
    expect(running()).toBe(pid);
    expect(consoles()).toHaveLength(baseline.length + 1);
    expect(cli("key", "HOME")).toMatchObject({ delivery: "sent" });
    const receipt = join(directory, token);
    await expect.poll(() => existsSync(receipt), { timeout: 5000 }).toBe(true);
    expect(readFileSync(receipt, "utf8")).toBe("[6, 6]");
    expect(running()).toBe(pid);
    sim("terminate", device, app);
    await expect.poll(consoles, { timeout: 5000 }).toEqual(baseline);
  },
);

it("keeps a long UTF-8 line and flushes one terminal at EOF", async () => {
  const directory = prepareLaunch();
  writeFileSync(join(directory, "long"), "1");
  const trial = listen(cli, "--app", app, "--launch", "--text", "Console-", "--timeout", "30s");
  await trial.ready();
  await expect
    .poll(() => trial.stdout.includes("still open") && trial.stdout.includes(" last"), {
      timeout: 15000,
    })
    .toBe(true);
  const token = `Console-${running()}`;
  const rows = trial.records;
  const stdout = rows.filter((row) => row.source === "stdout").map((row) => row.message);
  expect(stdout.includes(`${token} ${"打印😀".repeat(12000)}`)).toBe(true);
  expect(stdout.includes(`${token} ${"\x01".repeat(3000000)}`)).toBe(true);
  expect(stdout.at(-1)).toBe(`${token} still open`);
  expect(rows.filter((row) => row.source === "stderr").at(-1)?.message).toBe(`${token} last`);
});

it("preserves the console of a competing launch during readiness", async () => {
  const err = join(prepareLaunch(), "other.stderr");
  writeFileSync(err, "");
  const code = `
    const { execFileSync } = await import("node:child_process")
    let pid
    try {
      await mobileuse.logs({
        app:"${app}", follow:true,launch:true, onRecord(){},
        onReady(){
          const result=execFileSync("xcrun",["simctl","launch","--stderr=${err}","${device}","${app}"],{encoding:"utf8"})
          pid=Number(result.trim().split(": ")[1])
        }
      })
    } catch(error){return {pid,code:error.code,actual:error.data?.pid}}
  `;
  const result = cli("run", code);
  const pid = running();
  expect(pid).toBeTruthy();
  expect(result).toEqual({ pid, code: "DEVICE_BUSY", actual: pid });
  await expect
    .poll(() => readFileSync(err, "utf8"), { timeout: 5000 })
    .toContain(`Console-${pid} stderr`);
});
