import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { createMuse } from "../shared/cli.ts";
import { APP_ID, installDemo } from "./demo.ts";
import { adb, device, flatten, requireNode, startActivity } from "./device.ts";

const evalArgs = ["eval", "--timeout", "30s"];
const activity = "io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity";
const companion = `app.classLoader.loadClass("${activity}").getField("Companion").get(null)`;

beforeAll(installDemo);

function session() {
  const cli = createMuse({ android: { device, app: APP_ID } });
  onTestFinished(() => cli.close());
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
    `/* File header /* nested */ */
import /* platform */ android.os.Looper /* alias */ as Loop
val numbers = mutableListOf<Int>()
for (i in 1..6) if (i % 2 == 0) numbers.add(i)
mapOf("app" to app.packageName, "self" to self, "worker" to (Loop.myLooper() != Loop.getMainLooper()), "values" to numbers)
`,
  );
  expect(cli(...evalArgs, "--file", file)).toEqual({
    thread: "worker",
    value: { app: APP_ID, self: null, worker: true, values: [2, 4, 6] },
  });
  const { value } = cli(...evalArgs, companion);
  expect(value.handle).toMatch(/^obj_[a-f0-9]{32}$/);
  expect(value.type).toBe(`${activity}$Companion`);
  const artifacts = join(cli.home, "artifacts");
  expect(existsSync(artifacts) ? readdirSync(artifacts) : []).toEqual([]);
  cli("tree");
  cli("tree");
  expect(
    cli(
      ...evalArgs,
      value.handle,
      `listOf(self === ${companion}, self?.javaClass?.classLoader === app.classLoader, self)`,
    ),
  ).toEqual({
    target: value.handle,
    thread: "main",
    value: [true, true, value],
  });
});

it("mutates a live View once across captures and leaves the saved file intact", async () => {
  const cli = await launch(".MainActivity");
  const first = cli("tree", "--full", "--format", "json");
  const oldRef = cli("find", "帮助", "--exact").matches[0].ref;
  cli("tree");
  const { matches, snapshotPath } = cli("find", "帮助", "--exact");
  const ref = matches[0].ref;
  expect(snapshotPath).not.toBe(first.snapshotPath);
  expect(ref).toBe(oldRef);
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
  const updated = cli("tree", ref, "--full", "--format", "json");
  expect(updated.tree[0]).toMatchObject({ id: Number(ref.slice(1)), text: "Updated" });
  expect(updated.snapshotPath).not.toBe(snapshotPath);
  expect(readFileSync(snapshotPath)).toEqual(before);
  cli("tree");
  expect(cli("find", "Updated", "--exact").matches).toMatchObject([{ ref }]);
  expect(cli(...evalArgs, oldRef, "(self as android.widget.TextView).text.toString()").value).toBe(
    "Updated",
  );
  expect(receipt.count()).toBe(1);
});

it("keeps a detached View bound and resolves the same instance after reattachment", async () => {
  const cli = await launch(".MainActivity");
  const ref = cli("find", "帮助", "--exact").matches[0].ref;
  const receipt = trace();
  const { handle } = cli(
    ...evalArgs,
    ref,
    `val child = self as android.view.View
val parent = child.parent as android.view.ViewGroup
parent.tag = child
parent.removeView(child)
parent`,
  ).value;
  expect(cli("find", "帮助", "--exact").matches).toEqual([]);
  expect(cli.error(3, "tree", ref, "--format", "json").code).toBe("NOT_HITTABLE");
  expect(cli.error(3, "locate", ref).code).toBe("NOT_HITTABLE");
  expect(cli.error(3, ...evalArgs, ref, receipt.write)).toMatchObject({
    code: "NOT_HITTABLE",
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
  cli(
    ...evalArgs,
    handle,
    `val parent = self as android.view.ViewGroup
parent.addView(parent.tag as android.view.View)
parent.tag = null`,
  );
  expect(cli("find", "帮助", "--exact").matches).toMatchObject([{ ref }]);
  expect(cli(...evalArgs, ref, "(self as android.view.View).isAttachedToWindow").value).toBe(true);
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
  expect(root.bounds.width).not.toBe(button.bounds.width);
  for (const node of [root, button]) {
    expect(
      cli(
        ...evalArgs,
        `@${node.id}`,
        `val layout = app.classLoader.loadClass("androidx.compose.ui.layout.LayoutInfo")
check(layout.getMethod("isAttached").invoke(self) == true)
layout.getMethod("getWidth").invoke(self)`,
      ).value,
    ).toBe(node.bounds.width);
  }
});

it("keeps hidden fragments bound until they are removed", async () => {
  const cli = await launch("androidx.fragment.app.FragmentActivity");
  const page = `@${cli("tree", "--full", "--format", "json").pages[0].id}`;
  const types = `val fragment = app.classLoader.loadClass("androidx.fragment.app.Fragment")
val transaction = app.classLoader.loadClass("androidx.fragment.app.FragmentTransaction")
val manager = app.classLoader.loadClass("androidx.fragment.app.FragmentManager")`;
  cli(
    ...evalArgs,
    page,
    `${types}
val fm = self!!.javaClass.getMethod("getSupportFragmentManager").invoke(self)
val tx = manager.getMethod("beginTransaction").invoke(fm)
val child = fragment.getConstructor(Int::class.java).newInstance(android.R.layout.simple_list_item_1)
transaction.getMethod("add", Int::class.java, fragment).invoke(tx, android.R.id.content, child)
transaction.getMethod("commitNow").invoke(tx)`,
  );
  const ref = `@${cli("tree", "--full", "--format", "json").pages[0].children[0].id}`;
  function change(action: "hide" | "remove") {
    return cli(
      ...evalArgs,
      ref,
      `${types}
val fm = fragment.getMethod("getParentFragmentManager").invoke(self)
val tx = manager.getMethod("beginTransaction").invoke(fm)
transaction.getMethod("${action}", fragment).invoke(tx, self)
transaction.getMethod("commitNow").invoke(tx)
fragment.getMethod("isAdded").invoke(self)`,
    ).value;
  }
  expect(change("hide")).toBe(true);
  expect(change("remove")).toBe(false);
  expect(cli.error(3, ...evalArgs, ref, "app")).toMatchObject({
    code: expect.stringMatching(/^(NOT_HITTABLE|STALE_REF)$/),
    data: { execution: "not_started" },
  });
});

it("preserves deep results, shared instances, cycles and distinct keys with identical text", async () => {
  const cli = await launch(".MainActivity");
  const { value } = cli(
    ...evalArgs,
    `val cycle = mutableListOf<Any>()
cycle.add(cycle)
val keys = java.util.IdentityHashMap<String, Int>()
for (i in 1..2) keys[String(charArrayOf('a'))] = i
var nested: Any = listOf(app, app, cycle, keys, "😀".toCharArray())
repeat(5000) { nested = listOf(nested) }
nested`,
  );
  let leaf = value;
  for (let i = 0; i < 5000; i++) leaf = leaf[0];
  expect(leaf[0].handle).toMatch(/^obj_[a-f0-9]{32}$/);
  expect(leaf[0]).toEqual(leaf[1]);
  expect(leaf[2][0].handle).toMatch(/^obj_[a-f0-9]{32}$/);
  expect(leaf[3].toSorted()).toEqual([
    ["a", 1],
    ["a", 2],
  ]);
  expect(leaf[4].join("")).toBe("😀");
});

it("stops converting a main-thread collection after unlock", async () => {
  const cli = await launch(".MainActivity");
  const started = trace();
  const continued = trace();
  const child = cli.start(
    ...evalArgs,
    "--thread",
    "main",
    `object : AbstractList<Int>() {
    override val size = 10
    override fun get(index: Int): Int {
        if (index == 0) {
            ${started.write}
            Thread.sleep(2000)
        }
        if (index > 1) ${continued.write}
        return index
    }
}`,
  );
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  await expect.poll(started.count, { timeout: 30000 }).toBe(1);
  cli("unlock");
  await closed;
  expect(JSON.parse(output).error).toMatchObject({
    code: "LOCK_REQUIRED",
    data: { execution: "unknown" },
  });
  cli.env.MUSE_LOCK = cli("lock", "-d", device).lockId;
  expect(cli(...evalArgs, "--thread", "main", "app.packageName").value).toBe(APP_ID);
  expect(continued.count()).toBe(0);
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
    code: expect.stringMatching(/^(NOT_HITTABLE|STALE_REF)$/),
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
});

it("reads a private business field by reflection without compiling against the host", async () => {
  const cli = await launch(".MainActivity");
  const { matches } = cli("find", "--id", "tag_vip");
  expect(matches).toHaveLength(1);
  expect(
    cli(
      ...evalArgs,
      matches[0].ref,
      `val tag = requireNotNull(self)
tag.javaClass.getDeclaredField("label").apply { isAccessible = true }.get(tag)`,
    ).value,
  ).toBe("VIP");
});

it("rejects direct business class imports and cancels compilation before any writes", async () => {
  const cli = await launch(".MainActivity");
  const receipt = trace();
  expect(
    cli.error(
      2,
      ...evalArgs,
      `import ${activity}
${receipt.write}
CaseScenarioActivity.Companion`,
    ),
  ).toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringMatching(/unresolved reference/i),
    data: { execution: "not_started" },
  });
  expect(cli.error(7, "eval", receipt.write, "--timeout", "300ms")).toMatchObject({
    code: "TIMEOUT",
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
