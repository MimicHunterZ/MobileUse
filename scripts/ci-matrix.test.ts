import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { parse } from "yaml";
import { type Gate, workflowPlan } from "./ci-changes.ts";
import { suiteIds } from "./ci-e2e.ts";
import { type Evidence, verifyCI } from "./ci-evidence.ts";
import { devicePlan, macMatrix } from "./ci-matrix.ts";

test.each(["android", "ios"])("%s provisioning refuses local and self-hosted runners", (host) => {
  for (const env of [{}, { GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "self-hosted" }]) {
    const script = join(import.meta.dirname, `ci-${host}.sh`);
    const result = spawnSync("bash", [script], { env, encoding: "utf8" });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Requires a GitHub-hosted runner");
  }
});

function runs(...paths: string[]) {
  return devicePlan(paths)
    .jobs.flatMap((job) =>
      job.batches.flatMap((b) => b.suites.map((name) => `${job.runtime} ${b.app}/${name}`)),
    )
    .sort();
}

test("the Lifecycle host also drives swipe recovery on both systems and the two-device check", () => {
  const host = "demos/ios/Sources/Host/Lifecycle.swift";
  expect(runs(host)).toEqual(runs("e2e/ios/lifecycle.e2e.ts", "e2e/ios/swipe.e2e.ts"));
  expect(devicePlan([host]).manual.map((item) => item.id)).toContain("ios/multi");
});

test("all registered files select their own suite on every applicable host", () => {
  for (const id of suiteIds) {
    const [app, name] = id.split("/");
    const plan = devicePlan([`e2e/${id}.e2e.ts`]);
    for (const job of plan.jobs) {
      for (const batch of job.batches) expect(batch.only, id).toBeUndefined();
    }
    const actual = plan.jobs.flatMap((j) =>
      j.batches.flatMap((b) => b.suites.map((suite) => `${b.app}/${suite}`)),
    );
    if (id === "ios/multi" || id === "ios/isolation") {
      expect(actual).toEqual([]);
      expect(plan.manual.map((m) => m.id)).toEqual([id]);
    } else {
      expect(actual, id).toContain(id);
      expect(
        actual.every((key) => key === id),
        id,
      ).toBe(true);
      if (app === "flutter" && name !== "release")
        expect(plan.manual).toMatchObject([{ host: "flutter-android", id }]);
    }
  }
});

test("prebuilds only Swift hosts that will be installed by this job", () => {
  const prebuild = (suite: string) =>
    macMatrix(devicePlan([`e2e/${suite}.e2e.ts`])).map((job) => job.prebuild);
  expect(prebuild("ios/swipe")).toEqual(["Demo Lifecycle", "Demo Lifecycle"]);
  expect(prebuild("ios/eval")).toEqual(["Demo"]);
  expect(prebuild("ios/package")).toEqual(["Geometry", "Geometry"]);
  expect(prebuild("ios/input")).toEqual(["Geometry LegacyGeometry", "Geometry LegacyGeometry"]);
  expect(prebuild("ios/identity")).toEqual(["Locate", "Locate"]);
  expect(prebuild("ios/locate")).toEqual(["LocateScene Locate", "LocateScene Locate"]);
  const both = devicePlan(["e2e/ios/identity.e2e.ts", "e2e/ios/locate.e2e.ts"]);
  expect(macMatrix(both).map((job) => job.prebuild)).toEqual(prebuild("ios/locate"));
  for (const suite of ["controls", "heartbeat", "layout", "mixed"])
    expect(prebuild(`ios/${suite}`)).toEqual(["Demo"]);
  expect(prebuild("ios/lifecycle")).toEqual(["Lifecycle"]);
  expect(prebuild("ios/pages")).toEqual(["Pages"]);
  expect(prebuild("ios/occlusion")).toEqual(["Occlusion", "Occlusion"]);
  expect(prebuild("ios/startup")).toEqual(["", ""]);
  expect(prebuild("ios/logs")).toEqual([""]);
  expect(prebuild("flutter/eval")).toEqual([""]);
});

test("only native Eval and Flutter log producers need the debugger before simulator boot", () => {
  const needsDebugger = (path: string) =>
    macMatrix(devicePlan([path]))
      .filter((row) => row.lldb)
      .map((row) => row.id);
  expect(needsDebugger("e2e/ios/logs.e2e.ts")).toEqual([]);
  expect(needsDebugger("e2e/flutter/run-input.e2e.ts")).toEqual([]);
  expect(needsDebugger("e2e/ios/eval.e2e.ts")).toEqual(["ios-26-0-eval"]);
  expect(needsDebugger("e2e/flutter/eval.e2e.ts")).toEqual(["flutter-ios-26-0"]);
  expect(needsDebugger("e2e/flutter/logs.e2e.ts")).toEqual(["flutter-ios-26-0"]);
});

test("combining direct changes preserves every complete suite, including in Full CI", () => {
  function wholeSuites(paths: string[]) {
    const { jobs, manual } = devicePlan(paths);
    const keys = [
      ...manual.map((m) => `${m.host}/${m.id}`),
      ...jobs.flatMap((job) =>
        job.batches.flatMap((batch) =>
          batch.only ? [] : batch.suites.map((name) => `${job.runtime}/${batch.app}/${name}`),
        ),
      ),
    ];
    const unique = new Set(keys);
    expect(unique.size, paths.join(", ")).toBe(keys.length);
    return unique;
  }
  const files = suiteIds.map((id) => `e2e/${id}.e2e.ts`);
  const targets = files.map((file) => ({ file, keys: wholeSuites([file]) }));
  for (const [index, a] of targets.entries()) {
    for (const b of targets.slice(index)) {
      const expected = [...a.keys, ...b.keys];
      for (const paths of [
        [a.file, b.file],
        [a.file, b.file, "VERSION"],
      ]) {
        const actual = wholeSuites(paths);
        expect(
          expected.filter((key) => !actual.has(key)),
          paths.join(", "),
        ).toEqual([]);
      }
    }
  }
});

test("the default gate includes the old simulator matrix, Android instrumentation and Flutter smoke", () => {
  const plan = devicePlan([]);
  expect(plan.jobs.find((job) => job.id === "android-device")?.instrumentation).toBe(true);
  for (const version of ["18-5", "26-0"]) {
    const jobs = plan.jobs.filter((job) => job.runtime === version);
    const input = jobs.find((job) => job.id.endsWith("-input"));
    expect(input?.batches[0]?.suites).toEqual(["input", "package"]);
    expect(input?.batches.at(-1)?.suites).toEqual(["reconnect"]);
    expect(jobs.find((job) => job.id.endsWith("-locate"))?.batches[0]?.suites).toEqual(
      version === "26-0" ? ["identity", "locate", "session"] : ["identity", "locate"],
    );
    expect(input?.batches.some((b) => b.only?.length)).toBe(version === "26-0");
  }
  expect(plan.jobs.find((job) => job.id === "flutter-ios-26-0")?.batches[0]?.suites).toEqual([
    "run-input",
  ]);
  expect(plan.manual).toContainEqual(expect.objectContaining({ host: "flutter-android" }));
  const mixed = devicePlan(["VERSION", "e2e/ios/swiftui-tap.e2e.ts", "e2e/ios/logs.e2e.ts"]);
  const swift = mixed.jobs
    .flatMap((job) => job.batches)
    .filter((b) => b.suites.includes("swiftui-tap"));
  expect(swift).toHaveLength(1);
  expect(swift[0]?.only).toBeUndefined();
  expect(mixed.jobs.find((job) => job.id === "ios-26-0-logs")).toBeDefined();
});

test("direct, shared and platform-specific edits never request unrelated hosts", () => {
  expect(runs("e2e/ios/logs.e2e.ts")).toEqual(["26-0 ios/logs"]);
  expect(runs("e2e/android/locate-apk.e2e.ts")).toEqual(["offline android/locate-apk"]);
  expect(runs("e2e/android/build-locate.ts")).toEqual([
    "api-35 android/locate",
    "offline android/locate-apk",
  ]);
  expect(runs("e2e/input.ts", "e2e/flutter/locate.e2e.ts")).toEqual([
    "26-0 flutter/locate",
    "26-0 ios/lifecycle",
    "api-35 android/input",
  ]);
  expect(runs("e2e/shared/logs.ts")).toEqual([
    "26-0 flutter/logs",
    "26-0 ios/logs",
    "api-35 android/logs",
  ]);
  expect(runs("packages/mobileuse-daemon/src/logs/ios.ts")).toEqual([
    "26-0 flutter/logs",
    "26-0 ios/logs",
  ]);
  expect(runs("packages/mobileuse-daemon/src/logs/android.ts")).toEqual(["api-35 android/logs"]);
  for (const path of [
    "e2e/shared/kotlin.ts",
    ...["kotlin", "toolchain", "kotlin-jars", "setup-android"].map(
      (file) => `packages/mobileuse-daemon/src/eval/${file}.ts`,
    ),
  ]) {
    expect(runs(path)).toEqual(["api-35 android/eval"]);
    expect(
      devicePlan([path])
        .manual.map((item) => item.id)
        .sort(),
    ).toEqual(["flutter/eval", "flutter/logs"]);
  }
  expect(runs("packages/mobileuse-daemon/src/logs/android.ts", "e2e/flutter/logs.e2e.ts")).toEqual([
    "26-0 flutter/logs",
    "api-35 android/logs",
  ]);
  expect(runs("e2e/ios/locate.e2e.ts", "e2e/ios/locate.e2e.ts")).toEqual([
    "18-5 ios/locate",
    "26-0 ios/locate",
  ]);
  expect(runs("demos/ios/Sources/Host/SwiftUISample.swift")).toContain("18-5 ios/locate");
  expect(runs("e2e/ios/PathCheck.swift")).toEqual(["26-0 ios/catalog"]);
  for (const path of [
    "README.md",
    "packages/mobileuse-daemon/src/tree/tree-text.ts",
    "packages/cli/src/e2e.test.ts",
    "sdk/flutter/mobileuse_flutter/test/catalog_test.dart",
    "e2e/review.template.html",
  ])
    expect(runs(path), path).toEqual([]);
  expect(macMatrix(devicePlan(["sdk/android/mobileuse-sdk/src/main/kotlin/X.kt"]))).toEqual([]);
});

test.each([
  ["docs/cli.md", []],
  ["packages/cli/src/help.ts", ["typescript"]],
  ["packages/cli/src/output.ts", ["typescript"]],
  ["packages/mobileuse-daemon/src/tree/tree-text.ts", ["typescript"]],
  ["packages/cli/src/bin.test.ts", ["typescript"]],
  ["packages/mobileuse-daemon/src/logs/platform.test.ts", ["typescript", "mac-host"]],
  ["packages/cli/skill/SKILL.md", ["typescript", "mac-host"]],
  ["e2e/ios/logs.e2e.ts", ["typescript", "simulator"]],
  ["e2e/android/locate-apk.e2e.ts", ["typescript", "apk"]],
  ["e2e/android/logs.e2e.ts", ["typescript", "android-device"]],
  ["sdk/ios/Tests/MobileUseCoreTests/Case.swift", ["typescript", "ios"]],
  ["sdk/flutter/mobileuse_flutter/test/catalog_test.dart", ["typescript", "flutter"]],
  ["scripts/flutter-android-repo.sh", ["typescript", "flutter-aar", "flutter", "apk"]],
  [
    "sdk/android/mobileuse-flutter/build.gradle.kts",
    ["typescript", "android", "flutter-aar", "flutter", "apk"],
  ],
  ["e2e/flutter/git-release.ts", ["typescript", "apk"]],
  ["sdk/android/mobileuse-compose/src/test/kotlin/Foo.kt", ["typescript", "android"]],
] as const)("requires only the affected jobs for %s", (path, jobs) => {
  const { gate } = workflowPlan([path]);
  expect(
    Object.entries(gate.required)
      .filter(([, enabled]) => enabled)
      .map(([name]) => name)
      .sort(),
  ).toEqual(["changes", ...jobs].sort());
});

test("widget tests keep every Flutter SDK and add the Android host for library changes", () => {
  const tests = [
    "sdk/flutter/mobileuse_flutter/test/catalog_test.dart",
    "sdk/flutter/ui_packages_test/test/snapshot_test.dart",
  ];
  const only = workflowPlan([...tests, "docs/development.md", "packages/cli/src/bin.test.ts"]);
  expect(only.gate.required["flutter-aar"]).toBe(false);
  expect(only.checks.dart).toBe(true);
  expect(only.gate.versions).toEqual(["3.35.0", "3.47.6", "3.50.3"]);
  for (const source of [
    "sdk/flutter/mobileuse_flutter/lib/src/eval_bridge.dart",
    "sdk/flutter/mobileuse_flutter/pubspec.yaml",
    "sdk/flutter/mobileuse_flutter/android/build.gradle.kts",
    "demos/flutter/main.dart",
    "VERSION",
  ]) {
    expect(workflowPlan([...tests, source]).gate.required["flutter-aar"], source).toBe(true);
  }
});

test("full CI and Android bridge edits validate both Git and Maven consumption", () => {
  for (const files of [
    [],
    ["VERSION"],
    ["sdk/android/mobileuse-flutter/src/main/kotlin/Bridge.kt"],
  ]) {
    const { gate, apk } = workflowPlan(files);
    expect(gate.required).toMatchObject({ android: true, "flutter-aar": true, flutter: true });
    expect(apk).toContainEqual({ id: "flutter-apk" });
    expect(gate.versions).toEqual(["3.35.0", "3.47.6", "3.50.3"]);
  }
});

test("the Apple host tests the decoder without a simulator and object handles target Eval", () => {
  const bridge = "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter";
  const decoder = workflowPlan([`${bridge}/Tests/FlutterSnapshotDecoderTests.swift`]);
  expect(decoder.checks).toMatchObject({ ios: true, ios_bridge: false, dart: false });
  expect(decoder.plan.jobs).toEqual([]);
  expect(runs(`${bridge}/Sources/mobileuse_flutter/FlutterEvalBridge.swift`)).toEqual([
    "26-0 flutter/eval",
    "26-0 flutter/logs",
  ]);
  expect(runs("sdk/ios/Sources/MobileUseTransport/SessionObjects.swift")).toEqual([
    "26-0 flutter/eval",
    "26-0 flutter/logs",
    "26-0 ios/eval",
  ]);
  const core = runs("sdk/ios/Sources/MobileUseCore/MobileUseCore.swift");
  expect(core).toEqual(
    expect.arrayContaining(["18-5 ios/startup", "26-0 ios/locate", "26-0 flutter/eval"]),
  );
  expect(core).not.toContain("26-0 ios/logs");
  expect(runs("sdk/ios/Sources/MobileUseTransport/TreeResponse.swift")).toEqual([
    "26-0 flutter/catalog",
    "26-0 ios/catalog",
    "26-0 ios/mixed",
    "26-0 ios/session",
    "26-0 ios/swiftui-tap",
  ]);
});

test("packaging the Skill stays offline, while a runtime change checks the installed CLI", () => {
  const skill = workflowPlan([".agents/skills/mobileuse/SKILL.md"]);
  expect(skill.checks.tarball).toBe(true);
  expect(skill.plan.jobs).toEqual([]);
  const runtime = workflowPlan(["packages/cli/src/bin.ts"]);
  expect(runtime.installed.map((row) => row.runtime)).toEqual(["18-5", "26-0"]);
  expect(runtime.gate.required["android-device"]).toBe(true);
  expect(runtime.mac.map((row) => row.id)).toEqual(["flutter-ios-26-0"]);
});

test("iOS logging, Android input, symbolication and tree formatting keep distinct scope", () => {
  const logs = workflowPlan(["e2e/ios/logs.e2e.ts"]);
  expect(logs.mac.map((j) => j.id)).toEqual(["ios-26-0-logs"]);
  expect(logs.installed).toEqual([]);
  expect(workflowPlan(["packages/mobileuse-daemon/src/logs/ios.ts"]).checks.darwin).toBe(true);
  expect(macMatrix(devicePlan(["packages/mobileuse-daemon/src/input/adb-input.ts"]))).toEqual([]);
  expect(runs("packages/mobileuse-daemon/src/snapshot/ios-symbols.ts")).toEqual([
    "18-5 ios/locate",
    "26-0 ios/locate",
  ]);
  expect(
    runs("packages/mobileuse-daemon/src/tree/tree-text.ts", "e2e/ios/identity.e2e.ts"),
  ).toEqual(["18-5 ios/identity", "26-0 ios/identity"]);
  expect(runs("packages/mobileuse-daemon/src/snapshot/snapshot-store.ts")).toContain(
    "api-35 android/input",
  );
});

function coverage(gate: Gate, sdkBridge = gate.iosBridge === "ios") {
  const needs = Object.fromEntries(
    Object.entries(gate.required).map(([name, active]) => [
      name,
      {
        result: active ? "success" : "skipped",
        outputs: {
          bridge: name === "ios" && sdkBridge ? "success" : "skipped",
          ...(name === "mac-host" && {
            swiftSnippet: gate.swiftSnippet === name ? "success" : "skipped",
            dartSnippet: gate.dartSnippet === name ? "success" : "skipped",
          }),
        },
      },
    ]),
  );
  const evidence: Evidence[] = [
    ...gate.jobs.map((job) => ({
      id: job.id,
      revision: "sha",
      runtime: job.runtime,
      instrumentation: job.instrumentation,
      ...(gate.iosBridge === job.id && { iosBridge: true }),
      ...(gate.swiftSnippet === job.id && { swiftSnippet: true }),
      ...(gate.dartSnippet === job.id && { dartSnippet: true }),
      ...(job.runtime !== "offline" && { device: "target" }),
      runs: job.batches.map((b) => {
        const rows = b.suites.flatMap((name) =>
          (b.only ?? ["test"]).map((title) => ({
            file: `e2e/${b.app}/${name}.e2e.ts`,
            name: title,
          })),
        );
        return {
          app: b.app,
          platform: b.platform,
          ...(b.platform === "ios" && { iosVersion: job.runtime === "26-0" ? "26.0.1" : "18.5" }),
          ...(job.runtime !== "offline" && { device: "target" }),
          expected: rows,
          passed: rows,
        };
      }),
    })),
    ...gate.versions.map((version) => ({
      id: `flutter-${version}`,
      revision: "sha",
      runtime: version,
      instrumentation: false,
      runs: [],
    })),
  ];
  return { needs, evidence };
}

test("the Swift bridge runs once on the selected Flutter Mac or on the SDK host", () => {
  const symbols = "sdk/ios/Sources/MobileUseUIKit/SourceLocation.swift";
  const flutter = "e2e/flutter/input.e2e.ts";
  const sdk = workflowPlan([symbols]).gate;
  expect(sdk.iosBridge).toBe("ios");
  expect(sdk.jobs.some((job) => job.id.startsWith("flutter-ios"))).toBe(false);
  const solo = coverage(sdk);
  verifyCI(sdk, solo.needs, solo.evidence, "sha");
  expect(() => verifyCI(sdk, coverage(sdk, false).needs, solo.evidence, "sha")).toThrow(/bridge/);
  expect(workflowPlan([flutter]).gate.iosBridge).toBeNull();

  for (const paths of [[], [symbols, flutter], ["Package.swift"]]) {
    const { gate, mac } = workflowPlan(paths);
    expect(gate.required.ios).toBe(true);
    expect(gate.iosBridge).toBe("flutter-ios-26-0");
    expect(mac.filter((row) => row.id === gate.iosBridge && row.flutter)).toHaveLength(1);
    const { needs, evidence } = coverage(gate);
    verifyCI(gate, needs, evidence, "sha");
    const missing = evidence.map((item) => ({ ...item, iosBridge: false }));
    expect(() => verifyCI(gate, needs, missing, "sha")).toThrow(/bridge/);
    const wrong = coverage(gate, true).needs;
    expect(() => verifyCI(gate, wrong, missing, "sha")).toThrow(/bridge/);
    expect(() => verifyCI(gate, wrong, evidence, "sha")).toThrow(/bridge/);
  }
});

test("CI result requires each expected job, system, artifact, device, file and test exactly once", () => {
  const gate = workflowPlan([]).gate;
  const workflow = parse(
    readFileSync(new URL("../.github/workflows/ci.yml", import.meta.url), "utf8"),
  );
  expect(Object.keys(gate.required).sort()).toEqual(workflow.jobs.result.needs.sort());
  const { needs, evidence } = coverage(gate);
  verifyCI(gate, needs, evidence, "sha");
  const first = evidence.find((e) => e.id === "ios-18-5-input");
  if (!first) throw new Error("Missing baseline job");
  const others = evidence.filter((e) => e !== first);
  expect(() => verifyCI(gate, needs, others, "sha")).toThrow();
  expect(() => verifyCI(gate, needs, evidence.slice(0, -1), "sha")).toThrow();
  expect(() => verifyCI(gate, needs, [...evidence, first], "sha")).toThrow();
  for (const result of ["skipped", "cancelled", "failure"])
    expect(() => verifyCI(gate, { ...needs, installed: { result } }, evidence, "sha")).toThrow();
  for (const change of [
    { device: "other" },
    { revision: "other" },
    { runtime: "26-0" },
    { runs: [] },
    { runs: first.runs.map((run) => ({ ...run, app: "flutter" })) },
    { runs: first.runs.map((run) => ({ ...run, platform: "android" })) },
    { runs: first.runs.map((run) => ({ ...run, iosVersion: "26.0.1" })) },
    { runs: first.runs.map((run) => ({ ...run, iosVersion: "" })) },
    { runs: first.runs.map((run, i) => (i ? { ...run, iosVersion: "18.5.1" } : run)) },
    { runs: first.runs.map((run) => ({ ...run, passed: [] })) },
    { runs: first.runs.map((run) => ({ ...run, expected: [], passed: [] })) },
  ])
    expect(() => verifyCI(gate, needs, [...others, { ...first, ...change }], "sha")).toThrow();
  const docs = workflowPlan(["README.md"]).gate;
  verifyCI(docs, coverage(docs).needs, [], "sha");
});

test("the standalone gate checks downloaded artifacts before dependencies are installed", () => {
  const root = mkdtempSync(join(tmpdir(), "mobileuse-gate-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const file = join(import.meta.dirname, "ci-evidence.ts");
  const run = (gate: Gate, needs: Record<string, { result: string }>) =>
    execFileSync(process.execPath, [file], {
      cwd: root,
      env: {
        ...process.env,
        CI_GATE: JSON.stringify(gate),
        CI_NEEDS: JSON.stringify(needs),
        GITHUB_SHA: "sha",
      },
      stdio: "pipe",
      encoding: "utf8",
    });
  const docs = workflowPlan(["docs/cli.md"]).gate;
  expect(run(docs, coverage(docs).needs)).toContain("Verified 0 matrix results");
  const gate = workflowPlan([]).gate;
  const { needs, evidence } = coverage(gate);
  expect(() => run(gate, needs)).toThrow();
  for (const item of evidence) {
    const directory = join(root, "artifacts/proofs", `ci-proof-${item.id}`);
    mkdirSync(directory, { recursive: true });
    writeFileSync(join(directory, `${item.id}.json`), JSON.stringify(item));
  }
  expect(run(gate, needs)).toContain(`Verified ${evidence.length} matrix results`);
  writeFileSync(join(root, "artifacts/proofs", "ci-proof-android-apk", "extra.json"), "{}");
  expect(() => run(gate, needs)).toThrow();
});

test("samples only behind full Android instrumentation and lets a direct catalog edit take priority", () => {
  const source = "sdk/android/mobileuse-compose/src/main/kotlin/ComposeProvider.kt";
  const catalog = (...paths: string[]) =>
    devicePlan(paths)
      .jobs.flatMap((job) => job.batches)
      .find((b) => b.suites.includes("catalog"));
  expect(devicePlan([source]).jobs[0]?.instrumentation).toBe(true);
  expect(catalog(source)?.only).toEqual([
    "interop/round-trip",
    "interop/nested-hosts",
    "windows/native-dialog",
    "windows/compose-modal",
  ]);
  expect(catalog(source, "e2e/android/catalog.e2e.ts")?.only).toBeUndefined();
  expect(catalog("e2e/ios/PathCheck.swift")?.only).toEqual(["shapes"]);
  expect(catalog("e2e/ios/PathCheck.swift", "e2e/ios/catalog.ts")?.only).toBeUndefined();
});

test("tests gesture rules and text formatting on the host but captures actual SwiftUI on both runtimes", () => {
  const root = "sdk/ios/Sources/MobileUseUIKit";
  for (const name of ["GestureRules", "SwiftUITextFormat"]) {
    const rule = `${root}/${name}.swift`;
    const { gate } = workflowPlan([rule]);
    expect(gate.jobs, name).toEqual([]);
    expect(gate.required.ios).toBe(true);
    expect(gate.iosBridge).toBe("ios");
    const capture = `${root}/SwiftUIInteractions.swift`;
    const selected = runs(capture);
    expect(selected).toContain("18-5 ios/swiftui-tap");
    expect(selected).toContain("26-0 ios/swiftui-tap");
    expect(runs(rule, capture)).toEqual(selected);
  }
});

test("validates Swift JSON on the host and preserves real transport and bridge checks", () => {
  const transport = "sdk/ios/Sources/MobileUseTransport";
  for (const file of ["JsonTree.swift", "JsonStreamWriter.swift"]) {
    const source = `${transport}/${file}`;
    const workflow = workflowPlan([source]);
    expect(workflow.gate.jobs).toEqual([]);
    expect(workflow.gate.required.ios).toBe(true);
    expect(workflow.gate.iosBridge).toBe("ios");
    const server = `${transport}/SimulatorSession.swift`;
    expect(workflowPlan([source, server])).toEqual(workflowPlan([server]));
  }
  const generated = runs(`${transport}/GeneratedTransport.swift`);
  expect(generated).toEqual(
    expect.arrayContaining(["26-0 ios/eval", "26-0 flutter/eval", "26-0 ios/session"]),
  );
  expect(generated).not.toContain("26-0 ios/logs");
});

test("a change to the iOS session helper does not boot unrelated hosts or LLDB", () => {
  const fixture = "e2e/ios/fixture.ts";
  const nodes = "e2e/ios/nodes.ts";
  const host = "e2e/ios/host.ts";
  const selected = runs(fixture);
  expect(selected).toContain("26-0 ios/session");
  expect(selected).toContain("18-5 ios/reconnect");
  expect(selected).not.toContain("26-0 ios/eval");
  expect(runs(nodes)).toContain("26-0 ios/eval");
  for (const id of ["18-5 ios/startup", "26-0 ios/startup", "26-0 ios/logs"]) {
    expect(runs(host)).toContain(id);
    expect(runs(nodes)).not.toContain(id);
    expect(selected).not.toContain(id);
  }
  expect(runs(fixture, "e2e/ios/eval.e2e.ts")).toContain("26-0 ios/eval");
});

test("replays log decoders on the host and exercises live producers on their platform", () => {
  const dir = "packages/mobileuse-daemon/src/logs";
  for (const [parser, producer] of [
    ["android-logcat", "android"],
    ["ios-events", "ios"],
  ]) {
    const source = `${dir}/${parser}.ts`;
    const backend = `${dir}/${producer}.ts`;
    const { plan, gate } = workflowPlan([source]);
    expect(plan.jobs).toEqual([]);
    expect(gate.required.typescript).toBe(true);
    expect(runs(source, backend)).toEqual(runs(backend));
    expect(runs(backend).length).toBeGreaterThan(0);
  }
});

test("checks emitters on Linux and selects each changed output by its runtime", () => {
  const emitter = "protocol/codegen/swift/codec.ts";
  for (const file of [
    emitter,
    "protocol/codegen/plan.ts",
    "protocol/codegen/templates/kotlin/JsonParser.kt",
    "protocol/codegen/generation.test.ts",
    "packages/protocol/src/protocol.test.ts",
    "scripts/ci-matrix.test.ts",
  ]) {
    const { gate, plan } = workflowPlan([file]);
    expect(plan.jobs, file).toEqual([]);
    expect(
      Object.entries(gate.required)
        .filter(([, required]) => required)
        .map(([name]) => name),
    ).toEqual(["changes", "typescript"]);
  }
  for (const output of [
    "sdk/ios/Sources/MobileUseTransport/GeneratedTransport.swift",
    "sdk/android/mobileuse-transport/src/main/kotlin/GeneratedTransport.kt",
    "sdk/flutter/mobileuse_flutter/lib/src/generated_protocol.dart",
  ]) {
    const expected = workflowPlan([output]);
    expect(expected.plan.jobs.length).toBeGreaterThan(0);
    expect(workflowPlan([emitter, output])).toEqual(expected);
  }
  for (const shared of [
    "protocol/schema/ui.ts",
    "protocol/codegen/generate.ts",
    "protocol/codegen/targets.ts",
    "scripts/ci-matrix.ts",
    "unmapped",
  ]) {
    expect(workflowPlan([emitter, shared]).plan.full, shared).toBe(true);
  }
});

test("runs query and gesture rules without devices, preserving package and platform checks", () => {
  const daemon = "packages/mobileuse-daemon/src";
  const cli = "packages/cli/src";
  for (const file of [
    `${cli}/commands/find.ts`,
    `${cli}/definitions/tree.ts`,
    `${daemon}/snapshot/find.ts`,
    `${daemon}/snapshot/changes.ts`,
    `${daemon}/tree/tree-diff.ts`,
  ]) {
    expect(workflowPlan([file]).plan.jobs, file).toEqual([]);
    expect(runs(file, `${daemon}/snapshot/snapshot-store.ts`)).toContain("api-35 android/input");
  }
  for (const file of [
    `${cli}/commands/input.ts`,
    `${cli}/definitions/input.ts`,
    `${cli}/definitions/gestures.ts`,
    ...["tracks", "input-display", "input-gesture", "swipe", "tap-point"].map(
      (name) => `${daemon}/input/${name}.ts`,
    ),
  ]) {
    const plan = workflowPlan([file]);
    expect(plan.plan.jobs, file).toEqual([]);
    expect(plan.checks.tarball).toBe(true);
    for (const host of ["adb-input", "simulator-input", "track-progress"]) {
      const platform = `${daemon}/input/${host}.ts`;
      expect(runs(file, platform)).toEqual(runs(platform));
      expect(runs(platform).length).toBeGreaterThan(0);
    }
  }
});

test("checks real double taps and multi-touch without unrelated inputs or missing consumers", () => {
  const daemon = "packages/mobileuse-daemon";
  const double = `${daemon}/src/input/doubletap.ts`;
  const tracks = `${daemon}/src/input/track-progress.ts`;
  const indigo = `${daemon}/native/indigo-gesture.m`;
  const java = `${daemon}/native/MobileUseGesture.java`;
  const flutterInput = (...paths: string[]) =>
    devicePlan(paths)
      .jobs.flatMap((j) => j.batches)
      .find((b) => b.app === "flutter" && b.suites.includes("input"));
  expect(runs(double)).toEqual([
    "18-5 ios/package",
    "26-0 flutter/input",
    "26-0 flutter/locate",
    "26-0 flutter/run-input",
    "26-0 ios/catalog",
    "26-0 ios/package",
    "api-35 android/input",
  ]);
  expect(flutterInput(double)?.only).toEqual(["doubletap 双击"]);
  expect(
    devicePlan([double]).jobs.find((j) => j.id === "ios-26-0-native")?.batches[0]?.only,
  ).toEqual(["gestures"]);
  expect(runs(indigo)).toEqual([
    "18-5 ios/package",
    "18-5 ios/swipe",
    "26-0 flutter/input",
    "26-0 ios/package",
    "26-0 ios/swiftui-tap",
    "26-0 ios/swipe",
  ]);
  expect(runs(java)).toEqual(["api-35 android/input"]);
  expect(devicePlan([java]).manual).toContainEqual(
    expect.objectContaining({ host: "flutter-android", id: "flutter/input" }),
  );
  for (const file of [double, tracks, indigo]) {
    expect(
      workflowPlan([file]).installed.map((job) => job.runtime),
      file,
    ).toEqual(["18-5", "26-0"]);
  }
  expect(runs(tracks)).toEqual([...runs(indigo), ...runs(java)]);
  expect(flutterInput(indigo, tracks)?.only).toEqual(["gesture 多指手势"]);
  for (const file of [double, tracks, indigo, java])
    expect(workflowPlan([file]).checks.tarball, file).toBe(true);
  for (const other of [
    "VERSION",
    "e2e/flutter/input.e2e.ts",
    `${daemon}/src/input/simulator-input.ts`,
    tracks,
  ])
    expect(flutterInput(double, other)).not.toHaveProperty("only");
});

test("checks Eval arguments locally and keeps the platform checks for mixed changes", () => {
  const cli = "packages/cli/src/commands/eval.ts";
  const parser = "packages/mobileuse-daemon/src/eval/comments.ts";
  for (const file of [cli, "packages/cli/src/definitions/eval.ts", parser]) {
    const { gate, plan } = workflowPlan([file]);
    expect(gate.required.typescript).toBe(true);
    expect(plan.jobs, file).toEqual([]);
    expect(runs(file, "e2e/ios/eval.e2e.ts")).toEqual(["26-0 ios/eval"]);
  }
  expect(runs(cli, "packages/mobileuse-daemon/src/eval/execute.ts")).toEqual([
    "26-0 flutter/eval",
    "26-0 ios/eval",
    "api-35 android/eval",
  ]);
});

test("selects the Flutter consumers of each Eval runtime, including the Dart console", () => {
  const swift = "packages/mobileuse-daemon/src/eval/lldb-dap.ts";
  const dart = "packages/mobileuse-daemon/src/eval/dart.ts";
  const flutter = (...files: string[]) =>
    devicePlan(files).jobs.find((j) => j.id === "flutter-ios-26-0")?.batches;
  expect(flutter(swift)).toMatchObject([
    { suites: ["eval"], only: [expect.stringMatching(/^enforces native vs Flutter/)] },
    { suites: ["logs"], only: [expect.stringMatching(/^reads a Flutter host/)] },
  ]);
  expect(flutter("sdk/ios/Sources/MobileUseTransport/EvalEncoder.swift")).toEqual(flutter(swift));
  for (const name of ["MobileUseEvalBridge", "SessionObjects"]) {
    const source = `sdk/ios/Sources/MobileUseTransport/${name}.swift`;
    expect(flutter(source, swift), name).toEqual([
      { app: "flutter", platform: "ios", suites: ["eval", "logs"] },
    ]);
    expect(workflowPlan([source]).gate.iosBridge).toBe("flutter-ios-26-0");
  }
  expect(flutter(dart)).toMatchObject([
    { suites: ["eval"] },
    { suites: ["input"], only: ["dual 双引擎坐标", "remount 重新挂载视图"] },
    { suites: ["logs"], only: [expect.stringMatching(/^captures Dart standard streams/)] },
  ]);
  expect(flutter(dart)?.[0]?.only).toBeUndefined();
  expect(flutter(swift, dart)?.[0]).toEqual({
    app: "flutter",
    platform: "ios",
    suites: ["eval", "logs"],
  });
  for (const file of ["VERSION", "e2e/flutter/logs.e2e.ts"])
    expect(flutter(dart, file)?.find((b) => b.suites.includes("logs"))?.only).toBeUndefined();
});

test.each(["swift", "dart"])(
  "checks pure %s parsing on the host and requires compiler evidence",
  (language) => {
    const file = `packages/mobileuse-daemon/src/eval/${language}-parser.ts`;
    const { gate } = workflowPlan([file]);
    expect(gate.jobs).toEqual([]);
    expect(gate.required["mac-host"]).toBe(true);
    const { needs, evidence } = coverage(gate);
    const key = `${language}Snippet`;
    const missing = { ...needs, "mac-host": { result: "success", outputs: {} } };
    expect(() => verifyCI(gate, missing, evidence, "sha")).toThrow(key);
    verifyCI(
      gate,
      { ...needs, "mac-host": { result: "success", outputs: { [key]: "success" } } },
      evidence,
      "sha",
    );
    const wrapper = file.replace("-parser", "");
    expect(runs(file, wrapper)).toEqual(runs(wrapper));
    expect(runs(wrapper).length).toBeGreaterThan(0);
  },
);

test("reuses the selected Flutter host for Eval compilation and rejects missing or duplicate receipts", () => {
  const dir = "packages/mobileuse-daemon/src/eval";
  const { gate } = workflowPlan([`${dir}/swift.ts`, `${dir}/dart.ts`]);
  expect(gate.required["mac-host"]).toBe(false);
  expect(gate.dartSnippet).toBe("flutter-ios-26-0");
  expect(gate.swiftSnippet).toBe("flutter-ios-26-0");
  const { needs, evidence } = coverage(gate);
  verifyCI(gate, needs, evidence, "sha");
  for (const step of ["swiftSnippet", "dartSnippet"]) {
    const missing = evidence.map((entry) => ({ ...entry, [step]: false }));
    expect(() => verifyCI(gate, needs, missing, "sha")).toThrow(step);
    const duplicate = {
      ...needs,
      "mac-host": { result: "skipped", outputs: { [step]: "success" } },
    };
    expect(() => verifyCI(gate, duplicate, evidence, "sha")).toThrow(step);
  }
});

test("script-only edits cover each language while an Eval change takes priority per host", () => {
  const script = "packages/cli/src/code-mode/execution.ts";
  function evalBatches(...paths: string[]) {
    return devicePlan([script, ...paths])
      .jobs.flatMap((job) => job.batches)
      .filter((b) => b.suites.includes("eval"));
  }
  const scoped = evalBatches("packages/cli/src/commands/run.ts");
  expect(scoped.map((b) => b.app).sort()).toEqual(["android", "flutter", "ios"]);
  for (const batch of scoped) {
    expect(batch.suites).toEqual(["eval"]);
    expect(batch.only).toEqual([expect.stringMatching(/^mobileuse run /)]);
  }
  expect(
    macMatrix(devicePlan([script]))
      .map((job) => job.id)
      .sort(),
  ).toEqual(["flutter-ios-26-0", "ios-26-0-native"]);
  expect(runs(script)).not.toContain("26-0 flutter/logs");
  const native = devicePlan([script]).jobs.find((job) => job.id === "ios-26-0-native");
  expect(native?.batches.map((b) => [b.suites[0], b.only?.length])).toEqual([
    ["eval", 1],
    ["lifecycle", 1],
    ["logs", 2],
  ]);
  const mixed = devicePlan([script, "e2e/shared/logs.ts"]);
  expect(mixed.jobs.find((j) => j.id === "ios-26-0-logs")?.batches).toEqual([
    { app: "ios", platform: "ios", suites: ["logs"] },
  ]);
  expect(runs(script, "e2e/shared/logs.ts")).toContain("26-0 flutter/logs");
  const ios = evalBatches("e2e/ios/eval.e2e.ts");
  expect(ios.filter((b) => !b.only).map((b) => b.app)).toEqual(["ios"]);
  expect(evalBatches("packages/cli/src/commands/eval.ts")).toEqual(scoped);
  for (const path of [
    "packages/mobileuse-daemon/src/eval/execute.ts",
    "e2e/shared/eval.ts",
    "VERSION",
  ]) {
    const complete = evalBatches(path);
    expect(complete).toHaveLength(3);
    expect(
      complete.every((b) => !b.only),
      path,
    ).toBe(true);
  }
});

test("a removed suite still requires an explicit coverage migration even if all smoke jobs pass", () => {
  const { gate, plan } = workflowPlan(["e2e/android/retired.e2e.ts", "e2e/ios/identity.e2e.ts"]);
  expect(plan.full).toBe(true);
  const { needs, evidence } = coverage(gate);
  expect(() => verifyCI(gate, needs, evidence, "sha")).toThrow(/migration/);
});
