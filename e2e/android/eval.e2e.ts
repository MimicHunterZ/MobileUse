// @module-tag android-kotlin
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, expect, it, onTestFinished } from "vitest";
import { createMobileUse } from "../shared/cli.ts";
import { observeSuspendedEval, relock } from "../shared/eval.ts";
import { copyKotlin, externalKotlin, setupOffline } from "../shared/kotlin.ts";
import { APP_ID, installDemo } from "./demo.ts";
import { adb, device, flatten, requireNode, startActivity } from "./device.ts";

const evalArgs = ["eval", "--timeout", "30s"];
const activity = "io.github.mimichunterz.mobileuse.demo.debug.CaseScenarioActivity";
const companion = `app.classLoader.loadClass("${activity}").getField("Companion").get(null)`;
const userMethods = `import kotlin.coroutines.Continuation
val page = requireNotNull(self)
val rename = page.javaClass.getMethod("renameUser", String::class.java, Long::class.javaPrimitiveType, Continuation::class.java)`;

beforeAll(installDemo);

function session(prepare = copyKotlin) {
  const cli = createMobileUse({ android: { device, app: APP_ID } });
  cli.env.TMPDIR = cli.home;
  onTestFinished(() => cli.close());
  prepare(cli);
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
  return cli;
}

async function launch(activity: string, ...extras: string[]) {
  const cli = session();
  adb(device, "shell", "am", "force-stop", APP_ID);
  await startActivity(cli, APP_ID, activity, ...extras);
  return cli;
}

async function userForm() {
  const cli = await launch(".debug.CaseScenarioActivity", "--es", "scene", "structure/native");
  const page = `@${cli("tree", "--full", "--format", "json").pages[0].id}`;
  return { cli, page };
}

async function background(cli: ReturnType<typeof session>) {
  const pid = cli("apps").apps.find((app: { appId: string }) => app.appId === APP_ID).pid;
  expect(cli("key", "HOME").delivery).toBe("sent");
  await expect
    .poll(() => cli("apps").apps, { timeout: 10000 })
    .toContainEqual(expect.objectContaining({ appId: APP_ID, pid, foreground: false }));
}

function trace() {
  const id = randomUUID();
  return {
    write: `android.util.Log.i("MobileUseEvalTest", "${id}")`,
    count: () =>
      adb(device, "logcat", "-d", "-v", "raw", "-s", "MobileUseEvalTest:I")
        .split(/\r?\n/)
        .filter((line) => line === id).length,
  };
}

it("requires a verified installation and recovers in the same daemon without replay", async () => {
  const cli = session(externalKotlin);
  await startActivity(cli, APP_ID, ".MainActivity");
  const pid = cli("daemon", "status").pid;
  const receipt = trace();
  const expression = `${receipt.write}\n42`;
  const rejected = () => {
    expect(cli.error(2, ...evalArgs, expression)).toMatchObject({
      code: "COMPILE_ERROR",
      message: expect.stringContaining("mobileuse setup android"),
      data: { execution: "not_started" },
    });
    expect(receipt.count()).toBe(0);
  };
  rejected();
  const installed = setupOffline(cli);
  expect(cli(...evalArgs, "42").value).toBe(42);
  const stdlib = join(installed.path, "snippet", `kotlin-stdlib-${installed.snippetVersion}.jar`);
  const corrupt = readFileSync(stdlib);
  corrupt[0] = 0;
  writeFileSync(stdlib, corrupt);
  rejected();
  setupOffline(cli);
  rmSync(join(cli.home, "external"), { recursive: true });
  expect(cli("daemon", "status").pid).toBe(pid);
  expect(cli(...evalArgs, expression)).toEqual({ thread: "worker", value: 42 });
  expect(receipt.count()).toBe(1);
});

it("rejects newer stdlib APIs before writes and reports missing Android APIs after entry", async () => {
  const cli = await launch(".MainActivity");
  const receipt = trace();
  expect(
    cli.error(2, ...evalArgs, `${receipt.write}\nkotlin.uuid.Uuid.generateV7()`),
  ).toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringMatching(/unresolved reference/i),
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
  const code = `${receipt.write}\nandroid.app.NotificationChannel("example", "Example", 3).id`;
  if (Number(adb(device, "shell", "getprop", "ro.build.version.sdk")) < 26) {
    expect(cli.error(1, ...evalArgs, code)).toMatchObject({
      code: "EVAL_FAILED",
      message: expect.stringMatching(/NotificationChannel/),
      data: { execution: "failed" },
    });
  } else {
    expect(cli(...evalArgs, code).value).toBe("example");
  }
  expect(receipt.count()).toBe(1);
});

it("queries the running host without a snapshot and binds a returned singleton across captures", async () => {
  const cli = await launch(".MainActivity");
  const file = join(cli.home, "query.kt");
  writeFileSync(
    file,
    `/* File header /* nested */ */
import /* platform */ android.os.Looper /* alias */ as Loop
import kotlin.coroutines.*
val upper = suspendCoroutine<Int> { pending ->
    android.os.Handler(Loop.getMainLooper()).postDelayed({ pending.resume(6) }, 50L)
}
val numbers = mutableListOf<Int>()
for (i in 1..upper) if (i % 2 == 0) numbers.add(i)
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

it.each(["main", "worker"])("resumes a suspended View snippet on %s", async (thread) => {
  const cli = await launch(".MainActivity");
  const ref = cli("find", "帮助", "--exact").matches[0].ref;
  const main = thread === "main";
  const code = `import android.os.Looper
import kotlin.coroutines.*
fun onMain() = Looper.myLooper() == Looper.getMainLooper()
val before = onMain()
val callback = suspendCoroutine<Boolean> { pending ->
    (self as android.view.View).postDelayed({
        if (before) Thread { pending.resume(onMain()) }.start() else pending.resume(onMain())
    }, 50L)
}
return listOf(before, callback, onMain())`;
  expect(cli(...evalArgs, ref, "--thread", thread, code)).toEqual({
    target: ref,
    thread,
    value: [main, !main, main],
  });
});

it("awaits immediate and suspended business calls before returning the final expression", async () => {
  const { cli, page } = await userForm();
  const code = `${userMethods}
val before = callSuspend(page, "userName")
val start = android.os.SystemClock.elapsedRealtime()
val after = callSuspend(page, rename, "bob", 200L)
listOf(before, after, android.os.SystemClock.elapsedRealtime() - start, page)`;
  const { value } = cli(...evalArgs, page, code);
  expect(value.slice(0, 2)).toEqual(["alice", "bob"]);
  expect(value[2]).toBeGreaterThanOrEqual(190);
  expect(cli("find", "--id", "input_user").matches).toMatchObject([{ text: "bob" }]);
  expect(cli(...evalArgs, value[3].handle, 'callSuspend(self!!, "userName")').value).toBe("bob");
});

it("isolates suspend helpers from imports and accepts erased generic and escaped member names", async () => {
  const cli = await launch(".MainActivity");
  const code = `import android.os.Build as String
import kotlin.coroutines.Continuation
class Box<T>(val value: T) {
    suspend fun \`when\`(): T = value
    suspend fun <R> \`is\`(\`object\`: R): R = \`object\`
}
val box = Box(String.VERSION.SDK_INT >= 24)
val method = box.javaClass.getMethod("is", Any::class.java, Continuation::class.java)
listOf(callSuspend(box, "when"), callSuspend(box, method, 42), callSuspend(box, method, null))`;
  expect(cli(...evalArgs, code).value).toEqual([true, 42, null]);
});

it.each([
  ['"bob", -1L', "Invalid delay"],
  ['"", 100L', "Missing user name"],
])("reports the original business exception for suspend arguments %s", async (args, reason) => {
  const { cli, page } = await userForm();
  const code = `${userMethods}
callSuspend(page, rename, ${args})`;
  expect(cli.error(1, ...evalArgs, page, code)).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
    message: expect.stringContaining(`java.lang.IllegalArgumentException: ${reason}`),
  });
  expect(cli("find", "--id", "input_user").matches).toMatchObject([{ text: "alice" }]);
});

it("preserves an InvocationTargetException thrown by the snippet after suspension", async () => {
  const { cli, page } = await userForm();
  const code = `${userMethods}
callSuspend(page, rename, "bob", 100L)
throw java.lang.reflect.InvocationTargetException(IllegalStateException("inner"), "outer")`;
  expect(cli.error(1, ...evalArgs, page, code)).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
    message: "java.lang.reflect.InvocationTargetException: outer",
  });
  expect(cli("find", "--id", "input_user").matches).toMatchObject([{ text: "bob" }]);
});

it("returns Future and Deferred instances as handles without awaiting them", async () => {
  const cli = await launch(".MainActivity");
  const future = 'java.util.concurrent.CompletableFuture.completedFuture("ready")';
  const deferred = `app.classLoader.loadClass("kotlinx.coroutines.CompletableDeferredKt")
    .getMethod("CompletableDeferred", Any::class.java).invoke(null, "ready")`;
  const handle = expect.stringMatching(/^obj_[a-f0-9]{32}$/);
  expect(cli(...evalArgs, future).value).toEqual({
    handle,
    type: "java.util.concurrent.CompletableFuture",
  });
  expect(cli(...evalArgs, deferred).value).toEqual({
    handle,
    type: expect.stringContaining("Deferred"),
  });
});

it.each(["TIMEOUT", "LOCK_REQUIRED", "DISCONNECTED"])(
  "cancels a suspended business write on %s and accepts subsequent queries",
  async (reason) => {
    const { cli, page } = await userForm();
    const started = trace();
    const cancelled = trace();
    const code = `${userMethods}
try {
    ${started.write}
    callSuspend(page, rename, "late", 60000L)
} catch (failure: java.util.concurrent.CancellationException) {
    ${cancelled.write}
    throw failure
}`;
    const child = cli.start("eval", page, "--timeout", reason === "TIMEOUT" ? "12s" : "30s", code);
    const pending = await observeSuspendedEval(child, () => started.count() === 1);
    let next = cli;
    if (reason === "DISCONNECTED") {
      next = session();
      next("apps", "-d", device);
    } else if (reason === "LOCK_REQUIRED") {
      relock(cli, device);
    }
    await pending.expectInterrupted(reason);
    await expect.poll(cancelled.count, { timeout: 5000 }).toBe(1);
    expect(started.count()).toBe(1);
    expect(next("find", "--id", "input_user").matches).toMatchObject([{ text: "alice" }]);
  },
);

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
  const width = (id: number) =>
    cli(
      ...evalArgs,
      `@${id}`,
      `val layout = app.classLoader.loadClass("androidx.compose.ui.layout.LayoutInfo")
check(layout.getMethod("isAttached").invoke(self) == true)
layout.getMethod("getWidth").invoke(self)`,
    ).value;
  for (const node of [root, button]) expect(width(node.id)).toBe(node.bounds.width);
  await background(cli);
  expect(width(button.id)).toBe(button.bounds.width);
});

it("keeps a reused LazyColumn layout bound when its semantics ID changes before HOME", async () => {
  const cli = await launch(".debug.CaseScenarioActivity", "--es", "scene", "scroll/lazy");
  const nodes = flatten(cli("tree", "--full", "--format", "json").tree);
  const list = requireNode(
    nodes.find((n) => n.testId === "scroll-lazy-list"),
    "list",
  );
  const first = requireNode(
    nodes.find((n) => n.testId === "scroll-lazy-item-1"),
    "first row",
  );
  const ref = `@${first.id}`;
  const layout = (target: string) =>
    cli(
      ...evalArgs,
      target,
      `val layout = app.classLoader.loadClass("androidx.compose.ui.layout.LayoutInfo")
check(layout.getMethod("isAttached").invoke(self) == true)
check(layout.getMethod("isPlaced").invoke(self) == true)
listOf(self, layout.getMethod("getSemanticsId").invoke(self))`,
    ).value;
  const [original, semantics] = layout(ref);
  const { x, y, width, height } = list.bounds;
  const point = (dy: number) => `${Math.round(x + width / 2)},${Math.round(y + height * dy)}`;
  const swipe = cli("swipe", point(0.9), point(0.1), "--duration", "350");
  expect(swipe).not.toHaveProperty("ui");
  await background(cli);
  const current = layout(original.handle);
  expect(current[1]).not.toBe(semantics);
  expect(layout(ref)).toEqual(current);
});

it("rejects an original host reference after a gesture layout moves to another ComposeView", async () => {
  const cli = await launch(".debug.ComposeTapActivity", "--es", "scene", "move-host");
  const nodes = flatten(cli("tree", "--full", "--format", "json").tree);
  const gesture = requireNode(
    nodes.find((n) => n.testId === "moving"),
    "gesture",
  );
  const move = requireNode(
    nodes.find((n) => n.text === "Move"),
    "move",
  );
  const ref = `@${gesture.id}`;
  const inspect = (target: string) =>
    cli(
      ...evalArgs,
      target,
      `val layout = app.classLoader.loadClass("androidx.compose.ui.layout.LayoutInfo")
check(layout.getMethod("isAttached").invoke(self) == true)
check(layout.getMethod("isPlaced").invoke(self) == true)
val parent = layout.getMethod("getParentInfo")
val root = generateSequence(self) { parent.invoke(it) }.last()
listOf(self, root)`,
    ).value;
  const [original, root] = inspect(ref);
  const { x, y, width, height } = move.bounds;
  expect(
    cli("tap", `${Math.round(x + width / 2)},${Math.round(y + height / 2)}`),
  ).not.toHaveProperty("ui");
  const [current, nextRoot] = inspect(original.handle);
  expect(current).toEqual(original);
  expect(nextRoot).not.toEqual(root);
  await background(cli);
  const receipt = trace();
  expect(cli.error(3, ...evalArgs, ref, receipt.write)).toMatchObject({
    code: "NOT_HITTABLE",
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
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

it("transports deep Kotlin results and UTF-16 code units through the Android runtime", async () => {
  const cli = await launch(".MainActivity");
  const { value } = cli(
    ...evalArgs,
    `var nested: Any = "😀".toCharArray()
repeat(5000) { nested = listOf(nested) }
nested`,
  );
  let leaf = value;
  for (let i = 0; i < 5000; i++) leaf = leaf[0];
  expect(leaf.join("")).toBe("😀");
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
  cli.env.MOBILEUSE_LOCK = cli("lock", "-d", device).lockId;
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

it("keeps a live Activity available to eval while tree and locate require foreground", async () => {
  const cli = await launch(".MainActivity");
  const snapshot = cli("tree", "--full", "--format", "json");
  const page = `@${snapshot.pages[0].id}`;
  const view = `@${snapshot.tree[0].id}`;
  await background(cli);
  expect(cli.error(8, "tree", page).code).toBe("APP_NOT_FOREGROUND");
  expect(cli.error(8, "locate", view).code).toBe("APP_NOT_FOREGROUND");
  expect(cli(...evalArgs, page, "self is android.app.Activity").value).toBe(true);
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
  const label = () =>
    cli(
      ...evalArgs,
      matches[0].ref,
      `val tag = requireNotNull(self)
tag.javaClass.getDeclaredField("label").apply { isAccessible = true }.get(tag)`,
    ).value;
  expect(label()).toBe("VIP");
  await background(cli);
  expect(label()).toBe("VIP");
});

it.each(["foreground", "background"])(
  "rejects a removed adapter child retained in the %s",
  async (phase) => {
    const cli = await launch(".MainActivity");
    const nodes = flatten(cli("tree", "--full", "--format", "json").tree);
    const host = requireNode(
      nodes.find((n) => n.simpleName === "VipBadgeView"),
      "badge",
    );
    const child = requireNode(
      nodes.find((n) => n.testId === "tag_vip"),
      "VIP",
    );
    const receipt = trace();
    cli(
      ...evalArgs,
      `@${host.id}`,
      `val view = self as android.view.View
val tags = view.javaClass.getMethod("getTags").invoke(view) as MutableList<Any>
val prior = tags.first()
val replacement = prior.javaClass.getConstructor(String::class.java, String::class.java)
    .newInstance("tag_vip", "VIP")
view.tag = prior
if (${phase === "foreground"}) {
    val field = view.javaClass.superclass!!.getDeclaredField("tags").apply { isAccessible = true }
    field.set(view, object : AbstractList<Any>() {
        override val size = tags.size
        override fun get(index: Int): Any {
            if (index == 0) view.post { tags[0] = replacement }
            return tags[index]
        }
    })
} else {
    tags[0] = replacement
}
Unit`,
    );
    if (phase === "background") await background(cli);
    expect(cli.error(3, ...evalArgs, `@${child.id}`, receipt.write)).toMatchObject({
      code: "NOT_HITTABLE",
      data: { execution: "not_started" },
    });
    expect(receipt.count()).toBe(0);
  },
);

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

it("rejects a stale binding before submission if its SDK disconnects during compilation", async () => {
  const cli = await launch(".MainActivity");
  const page = cli("tree", "--full", "--format", "json").pages[0];
  const receipt = trace();
  const child = cli.start(...evalArgs, `@${page.id}`, receipt.write);
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (chunk) => {
    output += chunk;
  });
  await expect
    .poll(() => readdirSync(cli.home).some((name) => name.startsWith("mobileuse-eval-")), {
      timeout: 10000,
    })
    .toBe(true);
  adb(device, "shell", "am", "force-stop", APP_ID);
  expect((await closed)[0]).toBe(3);
  expect(JSON.parse(output).error).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(receipt.count()).toBe(0);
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

it("mobileuse run reports a Kotlin write still in flight when its worker exits", async () => {
  const cli = await launch(".MainActivity");
  const target = cli("find", "帮助", "--exact").matches[0].ref;
  const receipt = trace();
  const marker = join(cli.home, "exit");
  const update = `import kotlin.coroutines.*
val view = self as android.widget.TextView
view.text = suspendCoroutine<String> { pending -> view.post { pending.resume("Updated") } }
view.text.toString()`;
  const pending = `import kotlin.coroutines.*
suspendCoroutine<Unit> { reply ->
    ${receipt.write}
    android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({ reply.resume(Unit) }, 5000L)
}`;
  const child = cli.start(
    "run",
    "--timeout",
    "30s",
    `
    import { existsSync } from "node:fs"
    import { setTimeout } from "node:timers/promises"
    const result = await mobileuse.eval({ target: "${target}", code: ${JSON.stringify(update)} })
    if (result.value !== "Updated") throw new Error("Missing suspended write result")
    mobileuse.eval({ code: ${JSON.stringify(pending)} })
    while (!existsSync("${marker}")) await setTimeout(20)
    process.exit(1)
  `,
  );
  const closed = once(child, "close");
  let output = "";
  child.stdout.on("data", (data) => {
    output += data;
  });
  try {
    await expect.poll(receipt.count, { timeout: 60000 }).toBe(1);
  } finally {
    writeFileSync(marker, "");
  }
  expect((await closed)[0]).toBe(1);
  expect(JSON.parse(output).error.data).toMatchObject({
    exitCode: 1,
    commands: [
      { command: "eval", status: "succeeded", data: { target, thread: "main" } },
      { command: "eval", status: "pending", data: { execution: "unknown" } },
    ],
  });
  expect(cli("find", "Updated", "--exact").matches).toMatchObject([{ ref: target }]);
  expect(receipt.count()).toBe(1);
}, 90000);
