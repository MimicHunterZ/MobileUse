import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import {
  LOGS_PROBE_ID_PATTERN,
  LOGS_PROBE_TAG,
  type LogsResult,
} from "@mimichunterz/mobileuse-protocol";
import { assert, beforeAll, expect, it, onTestFinished } from "vitest";
import { relock } from "../shared/eval.ts";
import { APP_ID, adb, device, installDemo } from "./demo.ts";
import {
  callbacks,
  launch,
  secondaryProcess,
  setup,
  stopDemoAndCheckSystem,
  submitDraft,
  target,
} from "./log-fixture.ts";

beforeAll(installDemo, 600_000);

function probes(pid: number) {
  const pattern = new RegExp(LOGS_PROBE_ID_PATTERN);
  return adb(device, "logcat", "-d", "-v", "raw", `--pid=${pid}`, "-s", `${LOGS_PROBE_TAG}:I`)
    .split(/\r?\n/)
    .filter((line) => pattern.test(line));
}

it("waits before input, replays the receipt with new filters and rotates cursors on clear and relock", async () => {
  const { cli, pid } = await setup();
  const { ready, receipt, page } = cli(
    "run",
    `const ready = await mobileuse.logs({ mark: true })
    if (ready.state !== "active") return { ready }
    await mobileuse.input.key("DELETE")
    const pending = mobileuse.logs({ after: ready.endCursor, tag: "TapCase", text: "call submit:", wait: "5s" })
    const receipt = await mobileuse.input.key("ENTER")
    return { ready, receipt, page: await pending }`,
    ...target,
  );
  const app = { source: "app", appId: APP_ID, pid };
  expect(ready).toMatchObject({
    state: "active",
    entries: [],
    sources: [{ ...app, state: "active" }],
  });
  expect(receipt).toMatchObject({
    delivery: "sent",
    logs: {
      state: "active",
      cursor: expect.any(String),
      warnings: expect.any(Number),
      errors: expect.any(Number),
    },
    ui: { kind: "diff" },
  });
  expect(page).toMatchObject({
    state: "active",
    gaps: [],
    hasMore: false,
    entries: [
      {
        ...app,
        sessionId: ready.sources[0].sessionId,
        tag: "TapCase",
        message: "call submit:Draf",
        nativeLevel: "I",
        level: "info",
        buffer: "main",
        uid: expect.any(Number),
        tid: expect.any(Number),
      },
    ],
  });
  expect(cli("find", "Calls submit:Draf", "--exact", ...target).matches).toHaveLength(1);

  const after = ["--after", receipt.logs.cursor, ...callbacks];
  const miss = cli("logs", ...after, "--level", "warn");
  expect(miss.entries).toEqual([]);
  expect(cli("logs", "--after", miss.endCursor, ...callbacks).entries).toEqual([]);
  expect(cli("logs", ...after, "--since", "1m", "--level", "info").entries).toEqual(page.entries);
  const output = join(cli.home, "callbacks.jsonl");
  const args = ["logs", "export", ...after, "--output", output];
  expect(cli(...args)).toMatchObject({ output, written: 1, complete: true, gaps: [] });
  expect(cli.error(2, ...args)).toMatchObject({
    code: "INVALID_ARGS",
    data: { output, written: 0, complete: false },
  });
  expect(JSON.parse(readFileSync(output, "utf8"))).toEqual(page.entries[0]);

  const ids = probes(pid);
  expect(ids.length).toBeGreaterThan(0);
  expect(cli("logs", "--tag", LOGS_PROBE_TAG, ...target).entries).toEqual([]);
  cli("logs", "--clear");
  expect(cli.error(3, "logs", ...after)).toMatchObject({
    code: "STALE_REF",
    data: { reason: "cleared" },
  });
  const cleared = cli("logs", "--mark", ...target);
  expect(cleared.state).toBe("active");
  expect(probes(pid)).toEqual(ids);
  expect(cli("logs", ...callbacks, ...target).entries).toEqual([]);
  relock(cli, device);
  expect(cli.error(3, "logs", "--after", cleared.endCursor)).toMatchObject({
    code: "STALE_REF",
    data: { reason: "lock_changed" },
  });
  expect(cli("logs", "--mark", ...target).state).toBe("active");
  expect(probes(pid).some((id) => !ids.includes(id))).toBe(true);
  expect(cli("logs", ...callbacks, ...target).entries).toEqual([]);
});

it("preserves a stopped session, its system evidence and the next process separately", async () => {
  const { cli, pid } = await setup();
  const first = submitDraft(cli, pid);
  const { after } = first;

  stopDemoAndCheckSystem(cli, pid, "force-stop");
  await expect
    .poll(() => cli("logs", ...after, ...callbacks), { timeout: 10000 })
    .toMatchObject({
      state: "disconnected",
      entries: first.entries,
      gaps: expect.arrayContaining([expect.objectContaining({ reason: "disconnected" })]),
    });

  const nextPid = await launch(cli);
  const second = submitDraft(cli, nextPid);
  expect(second.sessionId).not.toBe(first.sessionId);
  expect(cli("logs", ...after, ...callbacks).entries).toEqual(first.entries);
  expect(cli("logs", ...after, ...callbacks, "--scope", "all").entries).toEqual([
    ...first.entries,
    ...second.entries,
  ]);
});

it("reports evictions under a small lock budget and keeps ordinary UUID messages", async () => {
  const { cli } = await setup("--log-buffer", "8KiB");
  const ready = cli("logs", "--mark", ...target);
  expect(ready.state).toBe("active");
  const id = randomUUID();
  cli(
    "eval",
    ...target,
    "--timeout",
    "30s",
    `
    repeat(64) { android.util.Log.i("Burst", "x".repeat(320) + it) }
    android.util.Log.i("Business", "${id}")
  `,
  );
  const result: LogsResult = cli("logs", "--after", ready.endCursor, "--text", id, "--wait", "5s");
  expect(result.entries).toMatchObject([{ tag: "Business", message: id }]);
  const gap = result.gaps.find((item) => item.reason === "evicted");
  assert(gap);
  expect(gap).toMatchObject({ source: "app", sessionId: ready.sources[0].sessionId });
  expect(cli("logs", "--after", gap.resumeCursor, "--text", id).entries).toEqual(result.entries);
});

it("streams repeated callbacks, cancels one reader and lets an idle lock expire", async () => {
  const { cli } = await setup();
  cli("unlock");
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device, "--ttl", "6s").lockId;
  const ready = cli("logs", "--mark", ...target);
  expect(ready.state).toBe("active");
  async function follow(cursor: string) {
    const child = cli.start("logs", "--after", cursor, ...callbacks, "--follow", "--wait", "200ms");
    const closed = once(child, "close");
    onTestFinished(async () => {
      if (child.exitCode === null) child.kill();
      await closed;
    });
    const messages: string[] = [];
    const lines = createInterface({ input: child.stdout });
    lines.on("line", (line) => messages.push(line));
    async function next() {
      await expect.poll(() => messages.length, { timeout: 12000 }).toBeGreaterThan(0);
      return JSON.parse(messages.shift() ?? "");
    }
    expect(await next()).toMatchObject({ ok: true, data: { state: "active", entries: [] } });
    return { child, closed, next };
  }

  const reader = await follow(ready.endCursor);
  for (const value of ["Draft", "Draf"]) {
    if (value === "Draf") cli("key", "DELETE", ...target);
    cli("key", "ENTER", ...target);
    const page = await reader.next();
    expect(page.data.entries).toMatchObject([{ message: `call submit:${value}` }]);
  }
  reader.child.kill("SIGINT");
  expect((await reader.closed)[0]).toBe(8);
  expect((await reader.next()).error.code).toBe("DISCONNECTED");

  const receipt = cli("key", "ENTER", ...target);
  const page = cli("logs", "--after", receipt.logs.cursor, ...callbacks, "--wait", "5s");
  expect(page.entries).toMatchObject([{ message: "call submit:Draf" }]);
  const idle = await follow(page.endCursor);
  expect((await idle.next()).error.code).toBe("LOCK_REQUIRED");
  expect((await idle.closed)[0]).toBe(4);
}, 45_000);

it("keeps two processes of one application separate before and after selecting both", async () => {
  const { cli, pid } = await setup();
  const first = submitDraft(cli, pid);
  const { app: main, after } = first;

  adb(
    device,
    "shell",
    "am",
    "start",
    "-W",
    "-n",
    `${APP_ID}/.debug.SecondaryTapActivity`,
    "--es",
    "scene",
    "keys",
  );
  const otherPid = Number(adb(device, "shell", "pidof", secondaryProcess));
  expect(otherPid).not.toBe(pid);
  const other = `${APP_ID}:${otherPid}`;
  await expect
    .poll(() => cli("apps", "-d", device).apps, { timeout: 15000 })
    .toEqual(
      expect.arrayContaining([
        expect.objectContaining({ appId: APP_ID, pid, foreground: false }),
        expect.objectContaining({ appId: APP_ID, pid: otherPid, foreground: true }),
      ]),
    );
  expect(cli.error(2, "logs", "--mark", ...target)).toMatchObject({
    code: "AMBIGUOUS",
    data: { apps: expect.arrayContaining([main, other]) },
  });
  expect(cli("key", "ENTER")).not.toHaveProperty("logs");
  await expect
    .poll(() => adb(device, "logcat", "-d", "-v", "raw", `--pid=${otherPid}`, "-s", "TapCase:I"))
    .toContain("call submit:Draft");
  const all = () => cli("logs", ...after, ...callbacks, "--scope", "all").entries;
  expect(all()).toEqual(first.entries);

  const next = cli("logs", "--mark", "--app", other);
  expect(next.state).toBe("active");
  expect(next.sources[0].sessionId).not.toBe(first.sessionId);
  cli("key", "DELETE", "--app", other);
  cli("key", "ENTER", "--app", other);
  const second = cli("logs", "--after", next.endCursor, ...callbacks, "--wait", "5s");
  expect(second.entries).toMatchObject([
    {
      pid: otherPid,
      appId: APP_ID,
      sessionId: next.sources[0].sessionId,
      message: "call submit:Draf",
    },
  ]);
  expect(cli("logs", ...after, ...callbacks).entries).toEqual(first.entries);
  expect(cli("logs", ...after, ...callbacks, "--app", other).entries).toEqual(second.entries);
  expect(all()).toEqual([...first.entries, ...second.entries]);
  const error = cli.error(2, "logs", ...target, ...callbacks);
  expect(error.code).toBe("AMBIGUOUS");
  expect(error.data.apps).toMatchObject([
    { target: main, sessionId: first.sessionId },
    { target: other, sessionId: next.sources[0].sessionId },
  ]);
  for (const { target: selector, after: cursor } of error.data.apps) {
    expect(cli("logs", "--after", cursor, ...callbacks).entries).toEqual(
      selector === main ? first.entries : second.entries,
    );
  }
});
