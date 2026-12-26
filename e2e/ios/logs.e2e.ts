import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LOGS_PROBE_TAG, type LogsResult } from "@mimichunterz/mobileuse-protocol";
import { expect, onTestFinished, test } from "vitest";
import { createMobileUse } from "../shared/cli.ts";
import { closeApps, concurrent } from "./dual.ts";
import { checkedDiff, dataFile, node, ref, session } from "./fixture.ts";
import { build, device, install, launch, output, sim, waitApp } from "./host.ts";

function exited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function runningPid(bundle: string) {
  const row = sim("spawn", device, "launchctl", "list")
    .split("\n")
    .find((line) => line.includes(bundle));
  return Number(row?.trim().split(/\s+/)[0]);
}

test("captures a non-SDK launch from its first Xcode console messages and exports only stdio", () => {
  const { app, bundle } = build("Console", "control");
  sim("install", device, app);
  const cli = createMobileUse();
  onTestFinished(() => cli.close());
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
  const { launched, endCursor } = cli("logs", "--launch", bundle);
  onTestFinished(() => {
    sim("terminate", device, bundle);
  });
  expect(launched.appId).toBe(bundle);
  const { pid } = launched;
  const token = `Console-${pid}`;
  const start = ["--after", endCursor, "--scope", "all", "--text", token];
  const query = (filter: string): LogsResult =>
    cli("logs", ...start, "--filter", `pid:${pid} ${filter}`, "--wait", "4s");
  const notices = query("subsystem:org.example.console category:launch library=:Host type:notice");
  expect(notices.entries).toMatchObject([
    {
      source: "app",
      appId: bundle,
      process: "Host",
      nativeLevel: "Default",
      message: `${token} Ready`,
    },
  ]);
  const notice = notices.entries[0];
  expect(notice).not.toHaveProperty("sessionId");
  expect(query(`tid:${notice?.tid} type:debug`).entries).toMatchObject([
    { message: `${token} Debug` },
  ]);
  expect(query("type:stdio category:stdout message:debugprint").entries).toMatchObject([
    { stdio: "stdout", message: `"${token} debugPrint"` },
  ]);
  expect(query("type:stdio -category:stdout").entries).toMatchObject([
    { stdio: "stderr", message: `${token} stderr` },
  ]);
  const consoleRows = query("type:stdio").entries;
  expect(consoleRows).toHaveLength(3);
  expect(query("type:stdio -debugPrint").entries).toEqual(
    consoleRows.filter((entry) => !entry.message.includes("debugPrint")),
  );
  expect(
    consoleRows.filter((entry) => entry.stdio === "stdout").map((entry) => entry.message),
  ).toEqual([`${token} Swift 输出`, `"${token} debugPrint"`]);
  const path = join(cli.home, "console.jsonl");
  const exported = cli("logs", "export", ...start, "--filter", "type:stdio", "--output", path);
  expect(exported).toMatchObject({ complete: true, written: 3 });
  expect(
    readFileSync(path, "utf8")
      .trimEnd()
      .split("\n")
      .map((row) => JSON.parse(row)),
  ).toEqual(consoleRows);
  expect(cli.error(4, "logs", "--launch", bundle)).toMatchObject({
    code: "DEVICE_BUSY",
    data: { pid },
  });
  expect(runningPid(bundle)).toBe(pid);
}, 600_000);

test("rejects a simulator that reused a process started during console preparation", async () => {
  const { app, bundle } = build("Console", "control");
  sim("install", device, app);
  const cli = createMobileUse();
  onTestFinished(() => cli.close());
  onTestFinished(() => {
    if (runningPid(bundle) > 0) sim("terminate", device, bundle);
  });
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
  const daemon = cli("daemon", "status").pid;
  const pending = concurrent(
    cli,
    "run",
    `
    try {
      return await mobileuse.logs({launch: "${bundle}"})
    } catch (error) {
      return {code: error.code, pid: error.data?.pid}
    }
  `,
  );
  const preparing = () =>
    spawnSync("pgrep", ["-P", String(daemon), "-f", `get_app_container ${device} ${bundle}`])
      .status === 0;
  await expect.poll(preparing, { interval: 5 }).toBe(true);
  process.kill(daemon, "SIGSTOP");
  let pid: number;
  try {
    pid = Number(sim("launch", device, bundle).split(": ")[1]);
  } finally {
    process.kill(daemon, "SIGCONT");
  }
  expect(await pending).toEqual({ code: "DEVICE_BUSY", pid });
  expect(runningPid(bundle)).toBe(pid);
}, 600_000);

test("returns the launched PID when the lock expires during simulator startup", () => {
  const { bundle } = install(device, "UIKit");
  const cli = createMobileUse();
  onTestFinished(() => cli.close());
  onTestFinished(() => {
    if (runningPid(bundle) > 0) sim("terminate", device, bundle);
  });
  const { launched, first } = cli(
    "run",
    `
    const { lockId } = await mobileuse.lock({device: "${device}", ttl: "200ms"})
    const pending = mobileuse.logs({launch: "${bundle}", lock: lockId})
    async function expired() {
      while ((await mobileuse.locks()).locks.length) await new Promise(resolve => setTimeout(resolve, 10))
      return "expired"
    }
    const first = await Promise.race([pending.then(() => "launched"), expired()])
    return {first, launched: (await pending).launched}
  `,
  );
  expect(first).toBe("expired");
  expect(cli("locks").locks).toEqual([]);
  expect(runningPid(bundle)).toBe(launched.pid);
}, 600_000);

test("keeps long Swift lines intact and releases collection without breaking the running app", async () => {
  const { bundle } = install(device, "UIKit");
  const cli = createMobileUse();
  onTestFinished(() => cli.close());
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
  const { launched, endCursor, cleared, order } = cli(
    "run",
    `
    await mobileuse.logs({scope: "all", filter: "message:unused"})
    const order: string[] = []
    const launch = mobileuse.logs({launch: "${bundle}"}).then(result => {
      order.push("launch")
      return result
    })
    await mobileuse.locks()
    const clear = mobileuse.logs({clear: true}).then(result => {
      order.push("clear")
      return result
    })
    const [result, cleared] = await Promise.all([launch, clear])
    return {...result, cleared: cleared.endCursor, order}
  `,
  );
  const { pid } = launched;
  let running = true;
  onTestFinished(() => {
    if (running) sim("terminate", device, bundle);
  });
  expect(order).toEqual(["launch", "clear"]);
  expect(cli.error(3, "logs", "--scope", "all", "--after", endCursor)).toMatchObject({
    code: "STALE_REF",
    data: { reason: "cleared" },
  });
  expect(cli("logs", "--scope", "all", "--after", cleared).state).toBe("active");
  await waitApp(cli, device, bundle, pid);
  const daemon = String(cli("daemon", "status").pid);
  function child(pattern: string) {
    const pid = Number(output("pgrep", "-P", daemon, "-f", pattern));
    expect(Number.isSafeInteger(pid) && pid > 0).toBe(true);
    return pid;
  }
  const relay = child("mobileuse-console$");
  const descriptors = () => output("lsof", "-nP", "-p", String(relay), "-Ff").split("\n");
  expect(descriptors()).toEqual(expect.arrayContaining(["f0", "f1", "f2"]));
  const mark = cli("logs", "--mark", "--app", bundle);
  const evaluate = (code: string) => cli("eval", "--app", bundle, "--timeout", "30s", code).value;
  expect(
    evaluate('print("start-" + String(repeating: "打印😀", count: 12000) + "-end")\nreturn true'),
  ).toBe(true);
  const page = cli(
    "logs",
    "--after",
    mark.endCursor,
    "--filter",
    "type:stdio message~:'^start-.*-end$'",
    "--wait",
    "4s",
  );
  expect(page.entries).toMatchObject([
    {
      pid,
      appId: bundle,
      sessionId: mark.sources[0].sessionId,
      stdio: "stdout",
      message: `start-${"打印😀".repeat(12000)}-end`,
    },
  ]);
  evaluate(
    'FileHandle.standardError.write(Data("last stderr".utf8))\ntry FileHandle.standardError.close()\nreturn true',
  );
  const tail = cli(
    "logs",
    "--after",
    page.endCursor,
    "--filter",
    "type:stdio category:stderr",
    "--text",
    "last stderr",
    "--wait",
    "4s",
  );
  expect(tail.entries).toMatchObject([{ pid, stdio: "stderr", message: "last stderr" }]);

  const pattern = `log-watch.*${device} log stream`;
  const watchers = output("pgrep", "-P", daemon, "-f", pattern).split(/\s+/).map(Number);
  expect(watchers).toHaveLength(2);
  const watcher = child(`${pattern}.*AND NOT`);
  expect(watchers).toContain(watcher);
  process.kill(watcher, "SIGTERM");
  await expect.poll(() => cli("logs", "--after", tail.endCursor).state).toBe("unavailable");
  await expect.poll(() => watchers.every(exited)).toBe(true);
  const resumed = cli("logs", "--mark", "--app", bundle);
  expect(resumed.state).toBe("active");
  evaluate('print("after resubscribe")\nreturn true');
  expect(
    cli(
      "logs",
      "--after",
      resumed.endCursor,
      "--filter",
      "type:stdio",
      "--text",
      "after resubscribe",
      "--wait",
      "4s",
    ).entries,
  ).toMatchObject([{ pid, stdio: "stdout", message: "after resubscribe" }]);

  cli("unlock");
  await expect.poll(() => descriptors().filter((fd) => /^f[012]$/.test(fd))).toEqual([]);
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
  expect(
    evaluate(
      'FileHandle.standardOutput.write(Data("released\\n".utf8))\nreturn Int(Darwin.write(1, "released\\n", 9))',
    ),
  ).toBe(9);
  await waitApp(cli, device, bundle, pid);
  sim("terminate", device, bundle);
  running = false;
  await expect.poll(() => exited(relay)).toBe(true);
}, 600_000);

test("separates same-named apps and restarted sessions while retaining one FIFO across apps", async () => {
  const demo = install(device, "Demo").bundle;
  const mixed = install(device, "Mixed").bundle;
  const running = new Set<string>();
  const cli = createMobileUse();
  onTestFinished(() =>
    closeApps(
      cli,
      Array.from(running, (bundle) => [device, bundle]),
    ),
  );
  const lock = cli("lock", "-d", device, "--log-buffer", "4MiB").lockId;
  cli.env.MOBILEUSE_LOCK = lock;
  const callbacks = ["--tag", "TapCase"];
  async function start(bundle: string) {
    const pid = launch(device, bundle, bundle === demo ? ["-scenario", "overlay"] : []);
    running.add(bundle);
    await waitApp(cli, device, bundle, pid);
    return pid;
  }
  function tap(bundle: string, pid: number, button: string) {
    const { query, tree } = session(cli, pid, bundle, lock);
    const ready = query("logs", "--mark");
    expect(ready).toMatchObject({
      state: "active",
      entries: [],
      sources: [{ source: "app", appId: bundle, pid, state: "active" }],
    });
    const view = tree();
    const receipt = query("tap", ref(node(view, button)));
    checkedDiff(receipt, view);
    expect(receipt.logs.state).toBe("active");
    const page = cli("logs", "--after", receipt.logs.cursor, ...callbacks, "--wait", "5s");
    const event = readFileSync(dataFile(device, bundle, `callbacks-${pid}`), "utf8");
    expect(page).toMatchObject({
      state: "active",
      gaps: [],
      entries: [
        {
          source: "app",
          appId: bundle,
          pid,
          sessionId: ready.sources[0].sessionId,
          process: "Host",
          path: expect.stringMatching(/\.app\/Host$/),
          subsystem: "io.github.mimichunterz.mobileuse.demo",
          category: "TapCase",
          nativeLevel: "Default",
          level: "info",
          message: `call ${event}`,
        },
      ],
    });
    return { entry: page.entries[0], after: receipt.logs.cursor, event };
  }

  const pid = await start(demo);
  const first = tap(demo, pid, "overlay-over");
  expect(first.event).toBe("上层按钮");
  const after = ["--after", first.after];
  const otherPid = await start(mixed);
  await waitApp(cli, device, demo, pid, false);
  const other = tap(mixed, otherPid, "star");
  expect(["star", "outer"]).toContain(other.event);
  expect(other.entry.path).not.toBe(first.entry.path);
  const ambiguous = cli.error(2, "logs", ...callbacks);
  expect(ambiguous.code).toBe("AMBIGUOUS");
  expect(ambiguous.data.apps).toMatchObject([
    { target: `${demo}:${pid}`, sessionId: first.entry.sessionId },
    { target: `${mixed}:${otherPid}`, sessionId: other.entry.sessionId },
  ]);
  expect(cli("logs", ...after, ...callbacks).entries).toEqual([first.entry]);
  expect(cli("logs", ...after, ...callbacks, "--app", mixed).entries).toEqual([other.entry]);
  expect(cli("logs", ...after, ...callbacks, "--scope", "all").entries).toEqual([
    first.entry,
    other.entry,
  ]);
  expect(cli("logs", "--tag", LOGS_PROBE_TAG, "--scope", "all").entries).toEqual([]);
  const system: LogsResult = cli("logs", ...after, "--scope", "system");
  expect(system.entries.length).toBeGreaterThan(0);
  expect(
    system.entries.every(
      (record) => record.source === "system" && ![pid, otherPid].includes(record.pid),
    ),
  ).toBe(true);

  sim("terminate", device, demo);
  running.delete(demo);
  await waitApp(cli, device, demo, null);
  expect(cli("logs", ...after, ...callbacks)).toMatchObject({
    state: "disconnected",
    entries: [first.entry],
  });
  const current = tap(demo, await start(demo), "overlay-over");
  expect(current.entry.sessionId).not.toBe(first.entry.sessionId);
  expect(cli("logs", ...after, ...callbacks).entries).toEqual([first.entry]);
  expect(cli("logs", ...after, ...callbacks, "--scope", "all").entries).toEqual([
    first.entry,
    other.entry,
    current.entry,
  ]);

  const quiet = ["logs", "--after", other.after, ...callbacks];
  expect(cli(...quiet).entries).toEqual([other.entry]);
  cli(
    "eval",
    "--app",
    demo,
    "--timeout",
    "30s",
    `let body = String(repeating: "x", count: 768)
    for batch in 0..<96 {
      for i in 0..<64 { NSLog("burst %d %@", batch * 64 + i, body) }
      try await Task.sleep(nanoseconds: 10_000_000)
    }
    NSLog("burst complete")
    return true`,
  );
  const latest = cli("logs", "--after", current.after, "--text", "burst complete", "--wait", "5s");
  expect(latest.entries).toMatchObject([{ appId: demo, message: "burst complete" }]);
  expect(cli(...quiet)).toMatchObject({
    entries: [],
    gaps: expect.arrayContaining([expect.objectContaining({ source: "app", reason: "evicted" })]),
  });
}, 600_000);
