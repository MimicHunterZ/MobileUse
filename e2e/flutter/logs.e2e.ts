import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { copyKotlin } from "../shared/kotlin.ts";
import { history, listen } from "../shared/logs.ts";
import { runDirectory } from "../shared/run.ts";
import { startPhase } from "../shared/timing.ts";
import { shell, simctl } from "./build.ts";
import { app, catalog, device, ios, launch, mobileuse, open, target } from "./fixture.ts";
import { captureFlutterTree } from "./wait.ts";

afterAll(() => mobileuse?.close());

async function phase<T>(name: string, run: () => T | Promise<T>) {
  const finish = startPhase(runDirectory(), name);
  let ok = false;
  try {
    const result = await run();
    ok = true;
    return result;
  } finally {
    finish(ok);
  }
}

// The first Flutter launch, LLDB attach and log show share one cold host.
// Use a separate outer limit for this integration, with bounded operations.
it.each(["discovery", "mounted", "detached"])(
  "first native log after %s",
  ios ? { timeout: 300_000 } : { tags: "android-kotlin" },
  readHostLogs,
);

async function readHostLogs(mode: string) {
  const scene = catalog.find((entry) => entry.id === "hybrid");
  if (!scene) throw new Error("Missing hybrid scene");
  if (!ios) copyKotlin(mobileuse);
  const pid = await phase("flutter launch", async () =>
    mode === "mounted" ? (await open(scene)).pid : launch(scene),
  );
  const text = randomUUID();
  const stream = listen(mobileuse, ...target, "--text", text, "--timeout", ios ? "120s" : "45s");
  await phase("log stream ready", () => stream.ready());
  // Write after LLDB detaches. Interrupting a synchronous expression can leave the log committed.
  const expression =
    mode === "detached" ? `await Task.yield()\nNSLog("${text}")` : `NSLog("${text}")`;
  console.log("before", mode, pid, text, Date.now());
  const result = await phase("native eval", () =>
    mobileuse.raw(
      "eval",
      ...target,
      "--runtime",
      "native",
      "--timeout",
      ios ? "90s" : "30s",
      expression,
    ),
  );
  console.log("native", mode, pid, Date.now(), result.stdout);
  if (result.code !== 0) {
    const lines = simctl(
      "spawn",
      device,
      "log",
      "show",
      "--last",
      "2m",
      "--style",
      "ndjson",
      "--predicate",
      `processID == ${pid} AND eventMessage CONTAINS "${text}"`,
    );
    console.log("after failure", mode, pid, lines.includes(text));
  }
  expect(result.code).toBe(0);
  expect(JSON.parse(result.stdout).data).toEqual({ thread: "worker", value: null });
  await expect
    .poll(() => stream.records, { timeout: 5000 })
    .toContainEqual(expect.objectContaining({ pid, app, message: text }));
  stream.child.kill();
  await stream.closed;
  const sample = () =>
    ios
      ? simctl(
          "spawn",
          device,
          "log",
          "show",
          "--last",
          "2m",
          "--style",
          "ndjson",
          "--predicate",
          `processID == ${pid} AND eventMessage CONTAINS "${text}"`,
        )
      : shell("logcat", "-d", "-v", "raw", "-s", "FlutterHost:I");
  await phase("platform history", () => expect.poll(sample, { timeout: 15000 }).toContain(text));
  const records = await phase("CLI history", () =>
    history(mobileuse, ...target, "--since", "2m", "--text", text),
  );
  console.log(
    "counts",
    mode,
    pid,
    stream.records.filter((r) => r.message === text).length,
    records.filter((r) => r.message === text).length,
  );
  expect(records).toContainEqual(
    expect.objectContaining({ source: ios ? "oslog" : "logcat", pid, app, message: text }),
  );
}

if (ios) it("captures Dart standard streams on a fresh Flutter launch", captureDartStreams);

async function captureDartStreams() {
  const id = randomUUID();
  const stream = listen(mobileuse, ...target, "--launch", "--text", id, "--timeout", "60s");
  await stream.ready();
  try {
    await expect
      .poll(() => mobileuse("apps", "-d", device).apps, { timeout: 15000 })
      .toContainEqual(expect.objectContaining({ appId: app, foreground: true }));
    await captureFlutterTree((ms) => mobileuse.raw("tree", ...target, "--timeout", `${ms}ms`));
    mobileuse(
      "eval",
      ...target,
      "--runtime",
      "flutter",
      "--library",
      "main.dart",
      "--timeout",
      "30s",
      `stdout.writeln("out-${id}"); stderr.writeln("err-${id}");return true;`,
    );
    await expect
      .poll(() => stream.records, { timeout: 5000 })
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            app,
            source: "stdout",
            message: `out-${id}`,
            receivedAt: expect.any(String),
          }),
          expect.objectContaining({
            app,
            source: "stderr",
            message: `err-${id}`,
            receivedAt: expect.any(String),
          }),
        ]),
      );
  } finally {
    stream.child.kill();
    await stream.closed;
    simctl("terminate", device, app);
  }
}
