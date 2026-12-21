import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { createMuse } from "../shared/cli.ts";
import { projectDir, shell, simctl } from "./build.ts";
import {
  app,
  catalog,
  device,
  ios,
  launch,
  muse,
  open,
  refresh,
  type Scenario,
  target,
} from "./fixture.ts";

const evalArgs = ["eval", "--timeout", "30s", ...target];
const evalScene: Scenario = {
  id: "eval",
  title: "Flutter eval",
  group: "eval",
  description: "Flutter eval target binding, cross-library, encoding, and lifecycle checks",
  report: false,
};

afterAll(() => muse?.close());

async function sendToBackground(pid: number) {
  expect(muse("key", "HOME", "-d", device).delivery).toBe("sent");
  await expect
    .poll(() => muse("apps", "-d", device).apps, { timeout: 10000 })
    .toContainEqual(expect.objectContaining({ appId: app, pid, foreground: false }));
}

async function bringToForeground(pid: number) {
  if (ios) {
    simctl("launch", device, app);
  } else {
    shell("am", "start", "-W", "--activity-single-top", "-n", `${app}/.MainActivity`);
  }
  await expect
    .poll(() => muse("apps", "-d", device).apps, { timeout: 10000 })
    .toContainEqual(expect.objectContaining({ appId: app, pid, foreground: true }));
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

  // Bind StatefulWidget: access private _State field, widget, renderObject, Theme.of(self), and setState.
  const inspected = muse(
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

  // Mutate state via void expression state.setState(...) without casting or private class names.
  const mutated = muse(
    ...evalArgs,
    panelRef,
    'state.setState(() { state._counter = 42; state._label = "count=42"; })',
  );
  expect(mutated).toEqual({ target: panelRef, thread: "main", value: null });

  // Frozen snapshot file remains byte-for-byte unchanged while refreshed tree observes updated UI.
  expect(readFileSync(snap.snapshotPath)).toEqual(beforeBytes);
  const updated = await refresh();
  expect(updated.tagged("eval-label").text).toBe("count=42");

  // Verify _pendingPins was consumed inline by wrapper without requiring flutterRelease.
  const pinCount = muse(
    ...evalArgs,
    "--library",
    "mobileuse_flutter/src/eval_bridge.dart",
    "MobileUseEvalBridge.debugPeekPin('nonexistent') == null",
  );
  expect(pinCount.value).toBe(true);

  // Bind StatelessWidget: state is null while widget & renderObject are populated.
  const statelessRes = muse(
    ...evalArgs,
    badgeRef,
    '{"stateIsNull": state == null, "title": widget.title, "hasRenderObject": renderObject != null}',
  );
  expect(statelessRes).toEqual({
    target: badgeRef,
    thread: "main",
    value: { stateIsNull: true, title: "badge-ready", hasRenderObject: true },
  });

  // Platform background semantics: Android runs in background; iOS hard-blocks before touching VM Service and recovers on resume.
  await sendToBackground(pid);
  if (ios) {
    expect(muse.error(8, ...evalArgs, "10 + 32")).toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { execution: "not_started" },
    });
    expect(muse.error(8, ...evalArgs, panelRef, "state._counter")).toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { execution: "not_started" },
    });
    await bringToForeground(pid);
    expect(muse(...evalArgs, "10 + 32")).toEqual({ thread: "main", value: 42 });
    expect(muse(...evalArgs, panelRef, "state._counter")).toEqual({
      target: panelRef,
      thread: "main",
      value: 42,
    });
  } else {
    expect(muse(...evalArgs, "10 + 32")).toEqual({ thread: "main", value: 42 });
    expect(muse(...evalArgs, panelRef, "state._counter")).toEqual({
      target: panelRef,
      thread: "main",
      value: 42,
    });
    await bringToForeground(pid);
  }

  // Keep a reference to the transient Element before unmounting so GC cannot collect it yet -> NOT_HITTABLE.
  muse(
    ...evalArgs,
    transientRef,
    "self.findAncestorStateOfType<_EvalProbePanelState>()!.holdDetached(self)",
  );
  muse(...evalArgs, panelRef, "state.setState(() { state._showTransient = false; })");
  await expect
    .poll(() => muse.error(3, ...evalArgs, transientRef, "self.mounted").code, {
      timeout: 5000,
      interval: 100,
    })
    .toBe("NOT_HITTABLE");
  expect(muse.error(3, ...evalArgs, transientRef, "self.mounted")).toMatchObject({
    code: "NOT_HITTABLE",
    data: { execution: "not_started" },
  });

  // After releasing and capturing a fresh snapshot, the retired element returns STALE_REF.
  muse(...evalArgs, panelRef, "state.clearDetached()");
  await refresh();
  expect(muse.error(3, ...evalArgs, transientRef, "self.mounted")).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
}, 120000);

it("supports --library cross-library access, obj_ handle chaining across short connections, large chunked payloads, full edge encoding, and error classification", async () => {
  await launch(evalScene);
  const snap = await refresh();
  const panelRef = `@${snap.tagged("eval-panel").id}`;

  // Unimported library symbol fails in root library, succeeds via --library suffix, and mints obj_ handle.
  expect(muse.error(2, ...evalArgs, "EvalRepo.instance")).toMatchObject({
    code: "COMPILE_ERROR",
    data: { execution: "not_started" },
  });

  const repoHandleRes = muse(...evalArgs, "--library", "eval_repo.dart", "EvalRepo.instance");
  expect(repoHandleRes.value).toMatchObject({
    handle: expect.stringMatching(/^obj_[a-f0-9]{32}$/),
    type: "EvalRepo",
  });
  const repoHandle = repoHandleRes.value.handle as string;

  // Subsequent call on a fresh short VM Service connection auto-locates EvalRepo's declaring library.
  expect(muse(...evalArgs, repoHandle, "self.bump(5)")).toEqual({
    target: repoHandle,
    thread: "main",
    value: 12,
  });
  expect(muse(...evalArgs, repoHandle, "self._secretCount")).toEqual({
    target: repoHandle,
    thread: "main",
    value: 12,
  });

  // --library NOT_FOUND and AMBIGUOUS with candidate URIs.
  expect(muse.error(3, ...evalArgs, "--library", "no_such_lib.dart", "1")).toMatchObject({
    code: "NOT_FOUND",
    data: { execution: "not_started" },
  });
  expect(muse.error(2, ...evalArgs, "--library", "material.dart", "1")).toMatchObject({
    code: "AMBIGUOUS",
    data: { execution: "not_started" },
  });

  // >64KB chunked string read over VM Service getObject(offset, count).
  const largeRes = muse(...evalArgs, "'A' * 98304");
  expect(typeof largeRes.value).toBe("string");
  expect((largeRes.value as string).length).toBe(98304);
  expect((largeRes.value as string).startsWith("AAAA")).toBe(true);
  expect((largeRes.value as string).endsWith("AAAA")).toBe(true);

  // Full edge encoding: unsafe ints, non-finite doubles, non-string & same-toString map keys, cycle, 5000-level nesting.
  const edgeRes = muse(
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

  const deepRes = muse(
    ...evalArgs,
    "Object? cur = 7; for (var i = 0; i < 5000; i++) { cur = <Object?>[cur]; } return cur;",
  );
  let node: unknown = deepRes.value;
  for (let i = 0; i < 5000; i++) {
    expect(Array.isArray(node)).toBe(true);
    node = (node as unknown[])[0];
  }
  expect(node).toBe(7);

  // Write then throw -> EVAL_FAILED (execution: "failed") while prior mutation persists.
  expect(
    muse.error(1, ...evalArgs, repoHandle, "self.bump(3); throw StateError('after-write');"),
  ).toMatchObject({
    code: "EVAL_FAILED",
    data: { execution: "failed" },
  });
  expect(muse(...evalArgs, repoHandle, "self._secretCount").value).toBe(15);

  // Timeout after request sent -> TIMEOUT (execution: "unknown") without replay.
  expect(
    muse.error(
      7,
      "eval",
      "--timeout",
      "400ms",
      ...target,
      panelRef,
      "final end = DateTime.now().add(const Duration(milliseconds: 1200)); while (DateTime.now().isBefore(end)) {}",
    ),
  ).toMatchObject({
    code: "TIMEOUT",
    data: { execution: "unknown" },
  });

  // Restarting app invalidates old @ref and old obj_ handle -> STALE_REF (not_started).
  await launch(evalScene);
  expect(muse.error(3, ...evalArgs, panelRef, "self.mounted")).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
  expect(muse.error(3, ...evalArgs, repoHandle, "self.tag")).toMatchObject({
    code: "STALE_REF",
    data: { execution: "not_started" },
  });
}, 120000);

it("enforces native vs Flutter routing, cross-platform file suffixes, and disambiguates multiple Flutter engines", async () => {
  const hybrid = catalog.find((entry) => entry.id === "hybrid");
  const dual = catalog.find((entry) => entry.id === "dual");
  if (!hybrid || !dual) throw new Error("Missing hybrid or dual scenario");

  const hybridSnap = await open(hybrid);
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
    muse.error(2, ...evalArgs, "--runtime", "flutter", nativeRef, "self.runtimeType.toString()"),
  ).toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });
  expect(
    muse.error(
      2,
      ...evalArgs,
      "--runtime",
      "native",
      flutterRef,
      ios ? "String(describing: type(of: self))" : "self.javaClass.simpleName",
    ),
  ).toMatchObject({ code: "INVALID_ARGS", data: { execution: "not_started" } });

  // Native @ref auto-routes to host native runtime even inside a Flutter app.
  if (ios) {
    expect(muse(...evalArgs, nativeRef, "(self as? UILabel)?.text")).toEqual({
      target: nativeRef,
      thread: "main",
      value: "iOS / Native host",
    });
    expect(muse(...evalArgs, "--runtime", "native", "Bundle.main.bundleIdentifier")).toEqual({
      thread: "worker",
      value: app,
    });
  } else {
    const nativeEval = muse(...evalArgs, nativeRef, "self?.javaClass?.simpleName");
    expect(nativeEval.target).toBe(nativeRef);
    expect(nativeEval.thread).toBe("main");
    expect(typeof nativeEval.value).toBe("string");
  }

  // File suffix routing (.dart / .swift / .kt) and cross-platform suffix rejection.
  const dartFile = join(muse.home, "probe.dart");
  const swiftFile = join(muse.home, "probe.swift");
  const ktFile = join(muse.home, "probe.kt");
  writeFileSync(dartFile, "1 + 2\n");
  writeFileSync(swiftFile, "Bundle.main.bundleIdentifier\n");
  writeFileSync(ktFile, "1 + 2\n");

  expect(muse(...evalArgs, "--file", dartFile)).toEqual({ thread: "main", value: 3 });
  if (ios) {
    expect(muse(...evalArgs, "--file", swiftFile)).toEqual({ thread: "worker", value: app });
    expect(muse.error(2, ...evalArgs, "--file", ktFile)).toMatchObject({
      code: "INVALID_ARGS",
      data: { execution: "not_started" },
    });
  } else {
    expect(muse(...evalArgs, "--file", ktFile)).toEqual({ thread: "worker", value: 3 });
    expect(muse.error(2, ...evalArgs, "--file", swiftFile)).toMatchObject({
      code: "INVALID_ARGS",
      data: { execution: "not_started" },
    });
  }

  // Dual Flutter engines: unbound returns AMBIGUOUS with candidates; bound @ref disambiguates.
  const dualSnap = await open(dual);
  const dualFlutterNode = dualSnap.nodes.find((n) => n.origin === "flutter" && n.text);
  if (!dualFlutterNode) throw new Error("Expected a Flutter text node in dual scene");

  const ambiguous = muse.error(2, ...evalArgs, "1 + 1");
  expect(ambiguous).toMatchObject({
    code: "AMBIGUOUS",
    data: { execution: "not_started" },
  });
  expect(ambiguous.message).toMatch(/isolates\//);

  const disambiguated = muse(
    ...evalArgs,
    `@${dualFlutterNode.id}`,
    "widget.runtimeType.toString()",
  );
  expect(disambiguated).toEqual({
    target: `@${dualFlutterNode.id}`,
    thread: "main",
    value: dualFlutterNode.simpleName,
  });
}, 120000);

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

  // Run standalone eval first to verify short connections close cleanly and do not block flutter attach.
  const repoHandle = muse(...evalArgs, "--library", "eval_repo.dart", "EvalRepo.instance").value
    .handle as string;
  muse(
    ...evalArgs,
    "--library",
    "mobileuse_flutter/src/eval_bridge.dart",
    repoHandle,
    "developer.Service.getInfo().then((info) { self.tag = info.serverUri?.toString() ?? ''; });",
  );
  let debugUri = "";
  await expect
    .poll(
      () => {
        const value = muse(...evalArgs, repoHandle, "self.tag").value;
        if (typeof value === "string" && value.startsWith("http://")) {
          debugUri = value;
          return true;
        }
        return false;
      },
      { timeout: 10000, interval: 150 },
    )
    .toBe(true);

  const attachProc = spawn("flutter", ["attach", `--debug-uri=${debugUri}`, "-d", device], {
    cwd: projectDir,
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

    // Collaborative eval via DDS 302 with @ref binding while flutter attach owns compileExpression.
    expect(
      muse(
        ...evalArgs,
        panelRef,
        'state.setState(() { state._counter = 99; state._label = "attached=99"; })',
      ),
    ).toEqual({ target: panelRef, thread: "main", value: null });
    const afterMutate = await refresh();
    expect(afterMutate.tagged("eval-label").text).toBe("attached=99");

    // Verify flutter attach remains healthy and hot reload still succeeds.
    const reloadCountBefore = (attachStdout.match(/Reloaded /g) ?? []).length;
    attachProc.stdin.write("r");
    await expect
      .poll(() => (attachStdout.match(/Reloaded /g) ?? []).length, {
        timeout: 30000,
        interval: 250,
      })
      .toBeGreaterThan(reloadCountBefore);

    // Isolated mused with no discoverable Flutter SDK must still evaluate via DDS without extracting kernel_blob.bin.
    const collabMuse = createMuse(ios ? {} : { android: { device, app } });
    try {
      const emptyFvm = join(collabMuse.home, "empty-fvm");
      mkdirSync(emptyFvm, { recursive: true });
      delete collabMuse.env.FLUTTER_ROOT;
      delete collabMuse.env.MUSE_FLUTTER_ROOT;
      collabMuse.env.FVM_CACHE_PATH = emptyFvm;
      collabMuse.env.PATH = stripFlutterFromPath(collabMuse.env.PATH);
      collabMuse.env.MUSE_LOCK = collabMuse("lock", "-d", device).lockId;

      expect(collabMuse(...evalArgs, "20 + 22")).toEqual({ thread: "main", value: 42 });
      expect(existsSync(join(collabMuse.home, "cache", "flutter"))).toBe(false);
    } finally {
      collabMuse.close();
    }

    expect(attachProc.exitCode).toBeNull();
  } finally {
    await stopAttachProcess(attachProc);
  }

  // After flutter attach detaches, standalone mode resumes cleanly.
  await expect
    .poll(
      () => {
        const res = muse.raw(...evalArgs, "30 + 12");
        if (res.code !== 0) return null;
        return JSON.parse(res.stdout).data?.value ?? null;
      },
      { timeout: 15000, interval: 300 },
    )
    .toBe(42);
}, 180000);
