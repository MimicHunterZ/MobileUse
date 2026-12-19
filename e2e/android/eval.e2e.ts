import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { createMuse, ROOT } from "../shared/cli.ts";
import { APP_ID, installDemo } from "./demo.ts";
import { adb, device, flatten, requireNode, startActivity } from "./device.ts";

const profile = (name: string) =>
  join(ROOT, "demos/android/build/mobileuse/eval", name, "profile.json");
const evalArgs = ["eval", "--timeout", "30s"];
const companion = "io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity.Companion";

beforeAll(() => {
  execFileSync(
    "./gradlew",
    [":demo-app:prepareMobileUseEval", ":demo-app:prepareDebugMobileUseEval"],
    {
      cwd: join(ROOT, "sdk/android"),
      stdio: "inherit",
    },
  );
  installDemo();
});

function session() {
  const cli = createMuse({ android: { device, app: APP_ID } });
  onTestFinished(() => cli.close());
  cli.env.MUSE_EVAL_BUILD = profile("debug");
  cli.env.MUSE_LOCK = cli("lock", "-d", device).lockId;
  return cli;
}

async function launch(activity: string, ...extras: string[]) {
  const cli = session();
  adb(device, "shell", "am", "force-stop", APP_ID);
  await startActivity(cli, APP_ID, activity, ...extras);
  return cli;
}

function trace() {
  const id = randomUUID();
  return {
    write: `android.util.Log.i("MuseEvalTest", "${id}")`,
    count: () =>
      adb(device, "logcat", "-d", "-v", "raw", "-s", "MuseEvalTest:I")
        .split(/\r?\n/)
        .filter((line) => line === id).length,
  };
}

it("queries the running host without a snapshot and binds a returned singleton across captures", async () => {
  const cli = await launch(".MainActivity");
  const file = join(cli.home, "query.kt");
  writeFileSync(
    file,
    `import android.os.Looper
val numbers = mutableListOf<Int>()
for (i in 1..6) if (i % 2 == 0) numbers.add(i)
mapOf("app" to app.packageName, "self" to self, "worker" to (Looper.myLooper() != Looper.getMainLooper()), "values" to numbers)
`,
  );
  expect(cli(...evalArgs, "--file", file, "--build", profile("platform"))).toEqual({
    thread: "worker",
    value: { app: APP_ID, self: null, worker: true, values: [2, 4, 6] },
  });
  const { value } = cli(...evalArgs, companion);
  expect(value.handle).toMatch(/^obj_[a-f0-9]{32}$/);
  expect(value.type).toBe(companion.replace(".Companion", "$Companion"));
  const artifacts = join(cli.home, "artifacts");
  expect(existsSync(artifacts) ? readdirSync(artifacts) : []).toEqual([]);
  cli("tree");
  cli("tree");
  expect(
    cli(
      ...evalArgs,
      value.handle,
      `listOf(self === ${companion}, io.github.mimichunterz.mobileuse.core.MobileUseCore.javaClass.classLoader === app.classLoader, self)`,
    ),
  ).toEqual({
    target: value.handle,
    thread: "main",
    value: [true, true, value],
  });
});

it("mutates the second snapshot's live View once and leaves frozen data intact", async () => {
  const cli = await launch(".MainActivity");
  cli("tree");
  const { matches, snapshotPath } = cli("find", "帮助", "--exact");
  const ref = matches[0].ref;
  const before = readFileSync(snapshotPath);
  const receipt = trace();
  const code = `(self as android.widget.TextView).text = "Updated"
${receipt.write}
error("after writing")`;
  expect(cli.error(1, ...evalArgs, ref, code)).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
    message: expect.stringContaining("after writing"),
  });
  expect(cli("tree", ref, "--full", "--format", "json").tree[0].text).toBe("帮助");
  expect(readFileSync(snapshotPath)).toEqual(before);
  cli("tree");
  expect(cli("find", "Updated", "--exact").matches).toHaveLength(1);
  expect(cli.error(3, ...evalArgs, ref, receipt.write)).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(1);
});

it("binds the corresponding Compose layout for both the root and button", async () => {
  const cli = await launch(".debug.ComposeTapActivity");
  const nodes = flatten(cli("tree", "--full", "--format", "json").tree);
  const root = requireNode(
    nodes.find((n) => n.origin === "compose"),
    "Compose root",
  );
  const button = requireNode(
    nodes.find((n) => n.testId === "button"),
    "button",
  );
  expect(root.id).not.toBe(button.id);
  for (const node of [root, button]) {
    expect(
      cli(
        ...evalArgs,
        `@${node.id}`,
        "self is androidx.compose.ui.layout.LayoutInfo && self.isAttached",
      ).value,
    ).toBe(true);
  }
});

it("rejects a collected object in the same session", async () => {
  const cli = await launch(".MainActivity");
  const receipt = trace();
  const { handle } = cli(...evalArgs, "Any()").value;
  expect(cli(...evalArgs, "System.gc(); System.runFinalization(); System.gc()").value).toBeNull();
  expect(cli.error(3, ...evalArgs, handle, receipt.write)).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
});

it("rejects a virtual node without an Android instance and a detached View", async () => {
  const cli = await launch(
    ".debug.CaseScenarioActivity",
    "--es",
    "scene",
    "semantics/virtual-chart",
  );
  const receipt = trace();
  const snapshot = cli("tree", "--full", "--format", "json");
  const nodes = flatten(snapshot.tree);
  const page = `@${snapshot.pages[0].id}`;
  expect(cli(...evalArgs, page, "self is android.app.Activity").value).toBe(true);
  const bar = requireNode(
    nodes.find((n) => n.origin === "a11y" && n.text === "一季度"),
    "bar",
  );
  const view = requireNode(
    nodes.find((n) => n.origin === "view"),
    "view",
  );
  expect(cli.error(6, ...evalArgs, `@${bar.id}`, receipt.write)).toMatchObject({
    code: "UNSUPPORTED",
    data: { execution: "not_started" },
  });
  await startActivity(cli, APP_ID, ".MainActivity");
  expect(cli.error(3, ...evalArgs, page, receipt.write)).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(cli.error(3, ...evalArgs, `@${view.id}`, receipt.write)).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
});

it("reports compiler, cancellation and APK mismatches before any writes", async () => {
  const cli = await launch(".MainActivity");
  const receipt = trace();
  const bad = join(cli.home, "mismatch.json");
  const config = JSON.parse(readFileSync(profile("debug"), "utf8"));
  writeFileSync(bad, JSON.stringify({ ...config, apkDigests: ["0".repeat(64)] }));
  expect(
    cli.error(2, ...evalArgs, "--build", profile("platform"), `${receipt.write}\n${companion}`),
  ).toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringMatching(/unresolved reference/i),
    data: { execution: "not_started" },
  });
  expect(cli.error(7, "eval", receipt.write, "--timeout", "300ms")).toMatchObject({
    code: "TIMEOUT",
    data: { execution: "not_started" },
  });
  expect(cli.error(6, ...evalArgs, receipt.write, "--build", bad)).toMatchObject({
    code: "BUILD_MISMATCH",
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
});

it("does not retry a timed out snippet after it starts", async () => {
  const cli = await launch(".MainActivity");
  const receipt = trace();
  expect(
    cli.error(7, "eval", `${receipt.write}\nThread.sleep(11000)`, "--timeout", "10s"),
  ).toMatchObject({
    code: "TIMEOUT",
    data: { execution: "unknown" },
  });
  expect(
    cli(
      ...evalArgs,
      "--thread",
      "main",
      "return listOf(app.packageName, android.os.Looper.getMainLooper() == android.os.Looper.myLooper())",
    ).value,
  ).toEqual([APP_ID, true]);
  expect(receipt.count()).toBe(1);
});

it("rejects old handles on a new connection to the same process and never replays lost responses", async () => {
  const cli = await launch(".MainActivity");
  const { handle } = cli(...evalArgs, "app").value;
  const pid = adb(device, "shell", "pidof", APP_ID);
  const receipt = trace();
  const child = cli.start(...evalArgs, `${receipt.write}\nThread.sleep(5000)`);
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  await expect.poll(receipt.count, { timeout: 30000 }).toBe(1);
  const next = session();
  next("apps", "-d", device);
  await closed;
  expect(JSON.parse(output).error).toMatchObject({
    code: "DISCONNECTED",
    data: { execution: "unknown" },
  });
  expect(next.error(3, ...evalArgs, handle, receipt.write)).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(adb(device, "shell", "pidof", APP_ID)).toBe(pid);
  expect(receipt.count()).toBe(1);
});
