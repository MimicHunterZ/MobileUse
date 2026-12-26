import { readFileSync } from "node:fs";
import { LOGS_PROBE_TAG, type LogsResult } from "@mimichunterz/mobileuse-protocol";
import { expect, onTestFinished, test } from "vitest";
import { createMobileUse } from "../shared/cli.ts";
import { closeApps } from "./dual.ts";
import { checkedDiff, dataFile, node, ref, session } from "./fixture.ts";
import { device, install, launch, sim, waitApp } from "./host.ts";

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
  const lock = cli("lock", "-d", device, "--log-buffer", "1MiB").lockId;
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
    return { entry: page.entries[0], after: ready.endCursor, event };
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
    for batch in 0..<24 {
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
