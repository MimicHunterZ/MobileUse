import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { createMobileUse } from "../shared/cli.ts";
import { observeSuspendedEval, relock } from "../shared/eval.ts";
import { copyKotlin } from "../shared/kotlin.ts";
import { projectDir, shell, simctl } from "./build.ts";
import {
  app,
  catalog,
  device,
  flatten,
  ios,
  launch,
  mobileuse,
  open,
  read,
  refresh,
  type Scenario,
  target,
} from "./fixture.ts";

const evalArgs = ["eval", "--timeout", ios ? "90s" : "30s", ...target];
const bridgeLibrary = ["--library", "mobileuse_flutter/src/eval_bridge.dart"];
const evalScene: Scenario = {
  id: "eval",
  title: "Flutter eval",
  group: "eval",
  description: "Flutter eval target binding, cross-library, encoding, and lifecycle checks",
  report: false,
};

afterAll(() => mobileuse?.close());

function scenario(id: string): Scenario {
  const scene = catalog.find((entry) => entry.id === id);
  if (!scene) throw new Error(`Missing Flutter scenario: ${id}`);
  return scene;
}

function resumeSignal(pid: number) {
  const signal = `resume-${pid}`;
  // Locate the container before eval so releasing a blocked isolate never
  // waits for simctl while the daemon is waiting for the pin release.
  const file = ios
    ? join(simctl("get_app_container", device, app, "data"), "tmp", signal)
    : undefined;
  function resume() {
    if (file) writeFileSync(file, "");
    else shell("run-as", app, "touch", `code_cache/${signal}`);
  }
  return { signal, resume };
}

async function waitForForeground(pid: number, foreground: boolean) {
  await expect
    .poll(() => mobileuse("apps", "-d", device).apps, { timeout: 10000 })
    .toContainEqual(expect.objectContaining({ appId: app, pid, foreground }));
}

async function sendToBackground(pid: number) {
  expect(mobileuse("key", "HOME", "-d", device).delivery).toBe("sent");
  await waitForForeground(pid, false);
}

async function bringToForeground(pid: number) {
  if (ios) {
    simctl("launch", device, app);
  } else {
    shell("am", "start", "-W", "--activity-single-top", "-n", `${app}/.MainActivity`);
  }
  await waitForForeground(pid, true);
}

it("binds Stateful/Stateless @ref with 4 variables, mutates UI while preserving snapshot file, and enforces platform background semantics", async () => {
  const pid = await launch(evalScene);
  const snap = await refresh();
  const beforeBytes = readFileSync(snap.snapshotPath);

  const panel = snap.tagged("eval-panel");
  const badge = snap.tagged("eval-badge");
  const transient = snap.tagged("eval-transient");
  const panelRef = `@${panel.id}`;
  const badgeRef = `@${badge.id}`;
  const transientRef = `@${transient.id}`;

  const inspected = mobileuse(
    ...evalArgs,
    panelRef,
    '{"count": state._counter, "widget": widget.runtimeType.toString(), "hasRenderObject": renderObject != null, "brightness": Theme.of(self).brightness.name}',
  );
  expect(inspected).toEqual({
    target: panelRef,
    thread: "main",
    value: {
      count: 3,
      widget: "EvalProbePanel",
      hasRenderObject: true,
      brightness: "light",
    },
  });

  const mutated = mobileuse(
    ...evalArgs,
    panelRef,
    'state.setState(() { state._counter = 42; state._label = "count=42"; })',
  );
  expect(mutated).toEqual({ target: panelRef, thread: "main", value: null });

  expect(readFileSync(snap.snapshotPath)).toEqual(beforeBytes);
  const updated = await refresh();
  expect(updated.tagged("eval-label").text).toBe("count=42");

  const pendingPinsAfterConsume = mobileuse(
    ...evalArgs,
    ...bridgeLibrary,
    "MobileUseEvalBridge.debugPendingPinCount",
  );
  expect(pendingPinsAfterConsume.value).toBe(0);

  expect(mobileuse.error(2, ...evalArgs, panelRef, "noSuchCompileSymbol + 1")).toMatchObject({
    code: "COMPILE_ERROR",
    data: { execution: "not_started" },
  });
  const pendingPinsAfterCompileError = mobileuse(
    ...evalArgs,
    ...bridgeLibrary,
    "MobileUseEvalBridge.debugPendingPinCount",
  );
  expect(pendingPinsAfterCompileError.value).toBe(0);

  const statelessRes = mobileuse(
    ...evalArgs,
    badgeRef,
    '{"stateIsNull": state == null, "title": widget.title, "hasRenderObject": renderObject != null}',
  );
  expect(statelessRes).toEqual({
    target: badgeRef,
    thread: "main",
    value: { stateIsNull: true, title: "badge-ready", hasRenderObject: true },
  });

  await sendToBackground(pid);
  if (ios) {
    expect(mobileuse.error(8, ...evalArgs, "10 + 32")).toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { execution: "not_started" },
    });
    expect(mobileuse.error(8, ...evalArgs, panelRef, "state._counter")).toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { execution: "not_started" },
    });
    await bringToForeground(pid);
    expect(mobileuse(...evalArgs, "10 + 32")).toEqual({ thread: "main", value: 42 });
    expect(mobileuse(...evalArgs, panelRef, "state._counter")).toEqual({
      target: panelRef,
      thread: "main",
      value: 42,
    });
  } else {
    expect(mobileuse(...evalArgs, "10 + 32")).toEqual({ thread: "main", value: 42 });
    expect(mobileuse(...evalArgs, panelRef, "state._counter")).toEqual({
      target: panelRef,
      thread: "main",
      value: 42,
    });
    await bringToForeground(pid);
  }

  // Hold a strong reference to the detached Element so GC cannot reclaim it before verifying NOT_HITTABLE.
  mobileuse(
    ...evalArgs,
    transientRef,
    "self.findAncestorStateOfType<_EvalProbePanelState>()!.holdDetached(self)",
  );
  mobileuse(...evalArgs, panelRef, "state.setState(() { state._showTransient = false; })");
  await expect
    .poll(() => mobileuse.error(3, ...evalArgs, transientRef, "self.mounted").code, {
      timeout: 5000,
      interval: 100,
    })
    .toBe("NOT_HITTABLE");
  expect(mobileuse.error(3, ...evalArgs, transientRef, "self.mounted")).toMatchObject({
    code: "NOT_HITTABLE",
    data: { execution: "not_started" },
  });

  mobileuse(...evalArgs, panelRef, "state.clearDetached()");
  await refresh();
  expect(mobileuse.error(3, ...evalArgs, transientRef, "self.mounted")).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
}, 120000);

it("awaits Dart expressions and statements, preserves UI changes and recovers from failing or pending futures", async () => {
  const panel = (await open(evalScene)).tagged("eval-panel");
  const ref = `@${panel.id}`;
  expect(mobileuse(...evalArgs, "Future.value(42)").value).toBe(42);
  expect(
    mobileuse(...evalArgs, "await for (final x in Stream<int>.value(42)) { return x; }").value,
  ).toBe(42);
  expect(
    mobileuse(
      ...evalArgs,
      "outer: await for (final x in Stream<int>.value(42)) { if (x < 0) break outer; return x; }",
    ).value,
  ).toBe(42);
  expect(mobileuse(...evalArgs, "await Future<void>.delayed(Duration.zero)").value).toBeNull();
  const result = mobileuse(
    ...evalArgs,
    ref,
    `
    if (await Future.value(self.mounted)) {
      final next = await Future<int>.delayed(Duration.zero, () => state._counter + 2);
      state.setState(() { state._counter = next; state._label = "async=$next"; });
      await WidgetsBinding.instance.endOfFrame;
      return state._counter;
    }
  `,
  );
  expect(result).toEqual({ target: ref, thread: "main", value: 5 });
  expect((await refresh()).tagged("eval-label").text).toBe("async=5");
  for (const error of ["StateError('after-await')", "TimeoutException('after-await')"]) {
    expect(
      mobileuse.error(1, ...evalArgs, `await Future<void>.value(); throw ${error};`),
    ).toMatchObject({
      code: "EVAL_FAILED",
      message: expect.stringContaining("after-await"),
      data: { execution: "failed" },
    });
  }
  expect(
    mobileuse.error(7, "eval", "--timeout", "10s", ...target, "Completer<int>().future"),
  ).toMatchObject({
    code: "TIMEOUT",
    data: { execution: "unknown" },
  });
  expect(mobileuse(...evalArgs, ref, "await Future.value(state._counter)").value).toBe(5);
  expect(
    mobileuse(...evalArgs, ...bridgeLibrary, "MobileUseEvalBridge.debugPendingPinCount").value,
  ).toBe(0);
}, 120000);

it.each([
  { reason: "LOCK_REQUIRED", state: "foreground" },
  { reason: "DISCONNECTED", state: "foreground" },
  { reason: "DISCONNECTED", state: "second engine" },
  ...(ios ? [{ reason: "LOCK_REQUIRED", state: "background" }] : []),
])(
  "stops waiting on $reason in the $state and discards a late Dart result",
  async ({ reason, state }) => {
    const secondEngine = state === "second engine";
    const scene = await open(secondEngine ? scenario("dual") : evalScene);
    const panel = secondEngine ? scene.text("dual-B") : scene.tagged("eval-panel");
    const { signal, resume } = resumeSignal(scene.pid);
    const child = mobileuse.start(
      ...evalArgs,
      "--library",
      "main.dart",
      `@${panel.id}`,
      `
      final resume = File(Directory.systemTemp.path + '/${signal}');
      if (resume.existsSync()) resume.deleteSync();
      record("started");
      while (!resume.existsSync()) {
        await Future<void>.delayed(const Duration(milliseconds: 20));
      }
      resume.deleteSync();
      record("finished");
      Timer.run(() => record("settled"));
      return Iterable<Object>.generate(1, (_) {
        record("encoded");
        return Object();
      });
    `,
    );
    const pending = await observeSuspendedEval(child, () => read().includes("started"));
    let next = mobileuse;
    try {
      if (state === "background") {
        // Device input is queued behind the pending eval.
        simctl("launch", device, "com.apple.Preferences");
        await waitForForeground(scene.pid, false);
      }
      if (reason === "LOCK_REQUIRED") {
        relock(mobileuse, device);
      } else {
        next = createMobileUse(ios ? {} : { android: { device, app } });
        next.env.MOBILEUSE_LOCK = next("lock", "-d", device).lockId;
        next("apps", "-d", device);
      }
      await pending.expectInterrupted(reason);
      if (state === "background") await bringToForeground(scene.pid);
      // A new eval would already reset the previous Dart session before the old body returns.
      resume();
      await expect.poll(read, { timeout: 5000 }).toContain("settled");
      expect(read()).toEqual(["started", "finished", "settled"]);
      const binding = secondEngine
        ? [next("find", "dual-B", "--exact", ...target).matches[0].ref]
        : [];
      expect(
        next(
          ...evalArgs,
          ...bridgeLibrary,
          ...binding,
          "MobileUseEvalBridge.debugSessionObjectCount",
        ).value,
      ).toBe(0);
    } finally {
      if (next !== mobileuse) next.close();
    }
  },
  120000,
);

it("supports --library cross-library access, obj_ handle chaining across short connections, large payloads, full edge encoding, and error classification", async () => {
  await launch(evalScene);
  const snap = await refresh();
  const panelRef = `@${snap.tagged("eval-panel").id}`;

  expect(mobileuse.error(2, ...evalArgs, "EvalRepo.instance")).toMatchObject({
    code: "COMPILE_ERROR",
    data: { execution: "not_started" },
  });

  const nested = mobileuse(
    ...evalArgs,
    ...bridgeLibrary,
    `
    final dynamic make = _MapEntries.new;
    final dynamic it = <Object?, Object?>{}.entries.iterator;
    final dynamic entry = make(it, false);
    return <dynamic>[1, entry, 3];
    `,
  );
  expect(nested.value).toEqual([
    1,
    { handle: expect.stringMatching(/^obj_[a-f0-9]{32}$/), type: "_MapEntries" },
    3,
  ]);

  const repoHandleRes = mobileuse(
    ...evalArgs,
    "--library",
    "eval_repo.dart",
    "Future.value(EvalRepo.instance)",
  );
  expect(repoHandleRes.value).toMatchObject({
    handle: expect.stringMatching(/^obj_[a-f0-9]{32}$/),
    type: "EvalRepo",
  });
  const repoHandle = repoHandleRes.value.handle as string;

  expect(mobileuse(...evalArgs, repoHandle, "self.bump(5)")).toEqual({
    target: repoHandle,
    thread: "main",
    value: 12,
  });
  expect(mobileuse(...evalArgs, repoHandle, "await Future.value(self._secretCount)")).toEqual({
    target: repoHandle,
    thread: "main",
    value: 12,
  });

  expect(mobileuse.error(3, ...evalArgs, "--library", "no_such_lib.dart", "1")).toMatchObject({
    code: "NOT_FOUND",
    data: { execution: "not_started" },
  });
  expect(mobileuse.error(2, ...evalArgs, "--library", "material.dart", "1")).toMatchObject({
    code: "AMBIGUOUS",
    data: { execution: "not_started" },
  });

  const largeRes = mobileuse(...evalArgs, "'A' * 98304");
  expect(typeof largeRes.value).toBe("string");
  expect((largeRes.value as string).length).toBe(98304);
  expect((largeRes.value as string).startsWith("AAAA")).toBe(true);
  expect((largeRes.value as string).endsWith("AAAA")).toBe(true);

  const edgeRes = mobileuse(
    ...evalArgs,
    `
      final cyclic = <Object?>[];
      cyclic.add(cyclic);
      final k1 = Object();
      final k2 = Object();
      return {
        "safeMax": 9007199254740991,
        "unsafePos": 9007199254740992,
        "unsafeNeg": -9007199254740992,
        "nan": double.nan,
        "inf": double.infinity,
        "negInf": double.negativeInfinity,
        "intMap": {1: "one", 2: "two"},
        "sameToStringMap": {k1: "first", k2: "second"},
        "cyclic": cyclic,
      };
      `,
  );
  expect(edgeRes.value).toMatchObject({
    safeMax: 9007199254740991,
    unsafePos: "9007199254740992",
    unsafeNeg: "-9007199254740992",
    nan: "NaN",
    inf: "Infinity",
    negInf: "-Infinity",
    intMap: [
      [1, "one"],
      [2, "two"],
    ],
    sameToStringMap: [
      [{ handle: expect.stringMatching(/^obj_[a-f0-9]{32}$/), type: "Object" }, "first"],
      [{ handle: expect.stringMatching(/^obj_[a-f0-9]{32}$/), type: "Object" }, "second"],
    ],
    cyclic: [{ handle: expect.stringMatching(/^obj_[a-f0-9]{32}$/), type: "List<Object?>" }],
  });
  const pairHandles = edgeRes.value.sameToStringMap as Array<[{ handle: string }, string]>;
  expect(pairHandles[0]?.[0].handle).not.toBe(pairHandles[1]?.[0].handle);

  const deepRes = mobileuse(
    ...evalArgs,
    "Object? cur = 7; for (var i = 0; i < 5000; i++) { cur = <Object?>[cur]; } return cur;",
  );
  let node: unknown = deepRes.value;
  for (let i = 0; i < 5000; i++) {
    expect(Array.isArray(node)).toBe(true);
    node = (node as unknown[])[0];
  }
  expect(node).toBe(7);

  expect(
    mobileuse.error(1, ...evalArgs, repoHandle, "self.bump(3); throw StateError('after-write');"),
  ).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
  });
  expect(mobileuse(...evalArgs, repoHandle, "self._secretCount").value).toBe(15);

  // Keep the isolate blocked until the CLI times out. A fixed sleep also
  // counts compilation time against the deadline and can delay pin release
  // long enough to close the SDK connection.
  const { signal, resume } = resumeSignal(snap.pid);
  const child = mobileuse.start(
    "eval",
    "--timeout",
    "10s",
    ...target,
    "--library",
    "main.dart",
    panelRef,
    `
      final resume = File(Directory.systemTemp.path + '/${signal}');
      if (resume.existsSync()) resume.deleteSync();
      final clock = Stopwatch()..start();
      record("eval-started");
      while (!resume.existsSync() && clock.elapsed.inSeconds < 30) {
        sleep(const Duration(milliseconds: 10));
      }
      resume.deleteSync();
      record("eval-finished");
    `,
  );
  const pending = await observeSuspendedEval(child, () => read().includes("eval-started"));
  try {
    await pending.expectInterrupted("TIMEOUT");
    expect(child.exitCode).toBe(7);
  } finally {
    resume();
  }
  await expect.poll(read, { timeout: 5000 }).toEqual(["eval-started", "eval-finished"]);
  expect(mobileuse(...evalArgs, panelRef, "self.mounted").value).toBe(true);

  await launch(evalScene);
  expect(mobileuse.error(3, ...evalArgs, panelRef, "self.mounted")).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(mobileuse.error(3, ...evalArgs, repoHandle, "self.tag")).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
}, 300_000);

it(
  "enforces native vs Flutter routing, cross-platform file suffixes, and disambiguates multiple Flutter engines",
  { tags: "android-kotlin", timeout: 300_000 },
  checkNativeRouting,
);

async function checkNativeRouting() {
  const hybridSnap = await open(scenario("hybrid"));
  const swiftFile = join(mobileuse.home, "probe.swift");
  writeFileSync(swiftFile, "await Task.yield()\nreturn Bundle.main.bundleIdentifier\n");
  const nativeNode = ios
    ? hybridSnap.tagged("native-host-banner")
    : hybridSnap.nodes.find((n) => n.origin === "view");
  const flutterNode = hybridSnap.nodes.find((n) => n.origin === "flutter");
  if (!nativeNode || !flutterNode) {
    throw new Error("Expected both native and flutter nodes in hybrid scene");
  }
  const nativeRef = `@${nativeNode.id}`;
  const flutterRef = `@${flutterNode.id}`;

  expect(
    mobileuse.error(
      2,
      ...evalArgs,
      "--runtime",
      "flutter",
      nativeRef,
      "self.runtimeType.toString()",
    ),
  ).toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });
  expect(
    mobileuse.error(
      2,
      ...evalArgs,
      "--runtime",
      "native",
      flutterRef,
      ios ? "String(describing: type(of: self))" : "self.javaClass.simpleName",
    ),
  ).toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

  if (ios) {
    // Start the cold debugger with the async file. Its body runs after
    // detach, before we exercise synchronous reads in the suspended host.
    expect(mobileuse(...evalArgs, "--file", swiftFile)).toEqual({ thread: "worker", value: app });
    expect(mobileuse(...evalArgs, nativeRef, "(self as? UILabel)?.text")).toEqual({
      target: nativeRef,
      thread: "main",
      value: "iOS / Native host",
    });
    expect(mobileuse(...evalArgs, "--runtime", "native", "Bundle.main.bundleIdentifier")).toEqual({
      thread: "worker",
      value: app,
    });
  } else {
    expect(mobileuse.error(2, ...evalArgs, nativeRef, "42")).toMatchObject({
      code: "COMPILE_ERROR",
      message: expect.stringContaining("mobileuse setup android"),
      data: { execution: "not_started" },
    });
    expect(mobileuse(...evalArgs, "--runtime", "flutter", "40 + 2").value).toBe(42);
    copyKotlin(mobileuse);
    const nativeEval = mobileuse(...evalArgs, nativeRef, "self?.javaClass?.simpleName");
    expect(nativeEval.target).toBe(nativeRef);
    expect(nativeEval.thread).toBe("main");
    expect(typeof nativeEval.value).toBe("string");
  }

  const nativeHandle = mobileuse(...evalArgs, nativeRef, "self").value.handle as string;
  expect(nativeHandle).toMatch(/^obj_[a-f0-9]{32}$/);
  expect(
    mobileuse(...evalArgs, "--runtime", "flutter", `{'handle':'${nativeHandle}','type':'View'}`),
  ).toEqual({
    thread: "main",
    value: { handle: nativeHandle, type: "View" },
  });
  expect(mobileuse(...evalArgs, nativeHandle, ios ? "self != nil" : "self != null")).toEqual({
    target: nativeHandle,
    thread: "main",
    value: true,
  });

  const dartFile = join(mobileuse.home, "probe.dart");
  const ktFile = join(mobileuse.home, "probe.kt");
  writeFileSync(dartFile, "await Future.value(1 + 2)\n");
  writeFileSync(
    ktFile,
    `import kotlin.coroutines.*
suspendCoroutine<Int> { reply ->
    android.os.Handler(android.os.Looper.getMainLooper()).post { reply.resume(1 + 2) }
}`,
  );

  expect(mobileuse(...evalArgs, "--file", dartFile)).toEqual({ thread: "main", value: 3 });
  if (ios) {
    expect(mobileuse.error(2, ...evalArgs, "--file", ktFile)).toMatchObject({
      code: "INVALID_ARGS",
      data: { execution: "not_started" },
    });
  } else {
    expect(mobileuse(...evalArgs, "--file", ktFile)).toEqual({ thread: "worker", value: 3 });
    expect(mobileuse.error(2, ...evalArgs, "--file", swiftFile)).toMatchObject({
      code: "INVALID_ARGS",
      data: { execution: "not_started" },
    });
  }

  const dualSnap = await open(scenario("dual"));
  const dualFlutterNode = dualSnap.nodes.find((n) => n.origin === "flutter" && n.text);
  if (!dualFlutterNode) throw new Error("Expected a Flutter text node in dual scene");

  const ambiguous = mobileuse.error(2, ...evalArgs, "1 + 1");
  expect(ambiguous).toMatchObject({
    code: "AMBIGUOUS",
    data: { execution: "not_started" },
  });
  expect(ambiguous.message).toMatch(/isolates\//);

  for (const label of ["dual-A", "dual-B"]) {
    const ref = `@${dualSnap.text(label).id}`;
    expect(
      mobileuse(...evalArgs, ...bridgeLibrary, ref, "MobileUseEvalBridge.debugPendingPinCount")
        .value,
    ).toBe(0);
  }

  const disambiguated = mobileuse(
    ...evalArgs,
    `@${dualFlutterNode.id}`,
    "widget.runtimeType.toString()",
  );
  expect(disambiguated).toEqual({
    target: `@${dualFlutterNode.id}`,
    thread: "main",
    value: dualFlutterNode.simpleName,
  });
}

function stripFlutterFromPath(pathEnv: string | undefined): string {
  const launcher = process.platform === "win32" ? "flutter.bat" : "flutter";
  return (pathEnv ?? "")
    .split(delimiter)
    .filter((dir) => dir && !existsSync(join(dir, launcher)))
    .join(delimiter);
}

async function stopAttachProcess(proc: ChildProcess): Promise<void> {
  if (proc.exitCode !== null) return;
  try {
    proc.stdin?.write("d");
    proc.stdin?.end();
  } catch {
    // Ignore stdin close races.
  }
  await new Promise<void>((resolve) => {
    const onExit = () => {
      clearTimeout(termTimer);
      clearTimeout(killTimer);
      resolve();
    };
    proc.once("exit", onExit);
    const termTimer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGTERM");
    }, 6000);
    const killTimer = setTimeout(() => {
      if (proc.exitCode === null) proc.kill("SIGKILL");
      proc.off("exit", onExit);
      resolve();
    }, 10000);
  });
}

it("coexists with external flutter attach via DDS 302 without starting local frontend_server and preserves hot reload", async () => {
  await launch(evalScene);
  const snap = await refresh();
  const panelRef = `@${snap.tagged("eval-panel").id}`;

  const debugUri = mobileuse(
    ...evalArgs,
    ...bridgeLibrary,
    "(await developer.Service.getInfo()).serverUri.toString()",
  ).value;
  expect(debugUri).toMatch(/^http:\/\//);

  const attachProc = spawn("flutter", ["attach", `--debug-uri=${debugUri}`, "-d", device], {
    cwd: projectDir(),
    stdio: ["pipe", "pipe", "pipe"],
  });
  let attachStdout = "";
  let attachStderr = "";
  attachProc.stdout.on("data", (chunk: Buffer) => {
    attachStdout += chunk.toString("utf8");
  });
  attachProc.stderr.on("data", (chunk: Buffer) => {
    attachStderr += chunk.toString("utf8");
  });

  try {
    await expect
      .poll(
        () => {
          if (attachProc.exitCode !== null) {
            throw new Error(
              `flutter attach exited early (${attachProc.exitCode})\n${attachStdout}\n${attachStderr}`,
            );
          }
          return /To detach, press "d"|Flutter run key commands/i.test(attachStdout);
        },
        { timeout: 60000, interval: 250 },
      )
      .toBe(true);

    expect(
      mobileuse(
        ...evalArgs,
        panelRef,
        'await Future<void>.delayed(Duration.zero); state.setState(() { state._counter = 99; state._label = "attached=99"; });',
      ),
    ).toEqual({ target: panelRef, thread: "main", value: null });
    const afterMutate = await refresh();
    expect(afterMutate.tagged("eval-label").text).toBe("attached=99");

    const reloadCountBefore = (attachStdout.match(/Reloaded /g) ?? []).length;
    attachProc.stdin.write("r");
    await expect
      .poll(() => (attachStdout.match(/Reloaded /g) ?? []).length, {
        timeout: 30000,
        interval: 250,
      })
      .toBeGreaterThan(reloadCountBefore);

    const collabMobileUse = createMobileUse(ios ? {} : { android: { device, app } });
    try {
      const emptyFvm = join(collabMobileUse.home, "empty-fvm");
      mkdirSync(emptyFvm, { recursive: true });
      delete collabMobileUse.env.FLUTTER_ROOT;
      delete collabMobileUse.env.MOBILEUSE_FLUTTER_ROOT;
      collabMobileUse.env.FVM_CACHE_PATH = emptyFvm;
      collabMobileUse.env.PATH = stripFlutterFromPath(collabMobileUse.env.PATH);
      collabMobileUse.env.MOBILEUSE_LOCK = collabMobileUse("lock", "-d", device).lockId;

      expect(collabMobileUse(...evalArgs, "Future.value(20 + 22)")).toEqual({
        thread: "main",
        value: 42,
      });
      expect(existsSync(join(collabMobileUse.home, "cache", "flutter"))).toBe(false);
    } finally {
      collabMobileUse.close();
    }

    expect(attachProc.exitCode).toBeNull();
  } finally {
    await stopAttachProcess(attachProc);
  }

  await expect
    .poll(
      () => {
        const res = mobileuse.raw(...evalArgs, "30 + 12");
        if (res.code !== 0) return null;
        return JSON.parse(res.stdout).data?.value ?? null;
      },
      { timeout: 15000, interval: 300 },
    )
    .toBe(42);
}, 180000);

it("evaluates in standalone mode from kernel_blob.bin without local Dart sources", async () => {
  await launch(evalScene);

  const libDir = join(projectDir(), "lib");
  const hiddenLibDir = join(projectDir(), "lib.e2e-hidden");
  expect(existsSync(libDir)).toBe(true);
  renameSync(libDir, hiddenLibDir);
  try {
    expect(existsSync(libDir)).toBe(false);
    const zeroSourceMobileUse = createMobileUse(ios ? {} : { android: { device, app } });
    try {
      zeroSourceMobileUse.env.MOBILEUSE_LOCK = zeroSourceMobileUse("lock", "-d", device).lockId;
      expect(zeroSourceMobileUse(...evalArgs, "await Future.value(19 + 23)")).toEqual({
        thread: "main",
        value: 42,
      });
      expect(
        zeroSourceMobileUse(
          ...evalArgs,
          "--library",
          "eval_repo.dart",
          "EvalRepo.instance.bump(1)",
        ),
      ).toEqual({ thread: "main", value: 8 });
      const snapRes = zeroSourceMobileUse("tree", "--full", "--format", "json", ...target);
      const panel = flatten(snapRes.tree).find((node) => node.testId === "eval-panel");
      expect(panel).toBeDefined();
      expect(zeroSourceMobileUse(...evalArgs, `@${panel?.id}`, "state._counter")).toEqual({
        target: `@${panel?.id}`,
        thread: "main",
        value: 3,
      });
    } finally {
      zeroSourceMobileUse.close();
    }
  } finally {
    if (existsSync(hiddenLibDir)) {
      renameSync(hiddenLibDir, libDir);
    }
  }
}, 120000);

it("mobileuse run records Dart writes and caught compile errors before an uncaught failure", async () => {
  const panel = (await open(evalScene)).tagged("eval-panel");
  const ref = `@${panel.id}`;
  const run = ["run", "--timeout", "30s", ...target];
  const handle = mobileuse(
    ...run,
    `
    const repo = await mobileuse.eval({ library: "eval_repo.dart", code: "Future.value(EvalRepo.instance)" })
    return repo.value.handle
  `,
  );
  const error = mobileuse.error(
    1,
    ...run,
    `
    const target = "${ref}"
    try { await mobileuse.eval({ target, code: "noSuchCompileSymbol + 1" }) }
    catch (error) { if (error.code !== "COMPILE_ERROR") throw error }
    await mobileuse.eval({ target, code: 'await Future<void>.delayed(Duration.zero); state.setState(() { state._counter = 42; state._label = "count=42"; });' })
    await mobileuse.eval({ target: "${handle}", code: "self.bump(5); throw StateError('after-write');" })
  `,
  );
  expect(error).toMatchObject({
    code: "EVAL_FAILED",
    data: {
      execution: "failed",
      line: 6,
      commands: [
        {
          command: "eval",
          status: "failed",
          code: "COMPILE_ERROR",
          data: { execution: "not_started" },
        },
        { command: "eval", status: "succeeded", data: { target: ref, thread: "main" } },
        { command: "eval", status: "failed", code: "EVAL_FAILED", data: { execution: "failed" } },
      ],
    },
  });
  expect((await refresh()).tagged("eval-label").text).toBe("count=42");
  expect(mobileuse(...evalArgs, handle, "self._secretCount").value).toBe(12);
  await launch(evalScene);
  expect(
    mobileuse.error(3, ...run, `return await mobileuse.eval({target: "${handle}", code: "1 + 1"})`),
  ).toMatchObject({ code: "STALE_REF", data: { execution: "not_started" } });
}, 120000);
