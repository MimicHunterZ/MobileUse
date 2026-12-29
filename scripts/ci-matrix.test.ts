import { execFileSync, spawnSync } from "node:child_process";
import { globSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("full Swift Eval shares the locate simulator with one short group and keeps every suite", () => {
  const locate = "e2e/ios/locate.e2e.ts";
  const startup = "e2e/ios/startup.e2e.ts";
  const logs = "e2e/ios/logs.e2e.ts";
  const swift = "e2e/ios/eval.e2e.ts";
  const short = ["geometry", "occlusion", "swipe"].map((name) => `e2e/ios/${name}.e2e.ts`);
  const inputs = [locate, startup, logs];
  const full = devicePlan([...inputs, swift]);
  expect(macMatrix(full)[0]?.id).toBe("ios-26-0-eval");
  expect(
    full.jobs.filter((job) => job.id.endsWith("-locate")).map((job) => job.batches[0]?.suites),
  ).toEqual([
    ["locate", "startup"],
    ["locate", "logs"],
  ]);
  expect(runs(...inputs, swift)).toEqual([...runs(...inputs), "26-0 ios/eval"].sort());
  expect(devicePlan(inputs).jobs).toHaveLength(5);
  expect(
    devicePlan([...inputs, "packages/cli/src/code-mode/execute.ts"]).jobs.some(
      (job) => job.id === "ios-18-5-startup",
    ),
  ).toBe(true);
  const reduced = devicePlan([locate, ...short, swift]);
  expect(reduced.jobs.filter((job) => job.runtime === "18-5")).toMatchObject([
    { id: "ios-18-5-locate", batches: [{ suites: ["locate", "geometry", "occlusion", "swipe"] }] },
  ]);
  expect(runs(locate, ...short, swift)).toEqual(
    [...runs(locate, ...short), "26-0 ios/eval"].sort(),
  );
});

test("the release entry expands all suites with no subsets, separating dedicated devices", () => {
  const { gate, plan, installed } = workflowPlan([], true);
  const selected = gate.jobs.flatMap((job) =>
    job.batches.flatMap((batch) => {
      expect(batch.only).toBeUndefined();
      return batch.suites.map((name) => `${job.runtime} ${batch.app}/${name}`);
    }),
  );
  const manual = new Set(["ios/multi", "ios/isolation"]);
  const expected = suiteIds.flatMap((id) => {
    if (manual.has(id)) return [];
    if (id === "android/locate-apk" || id === "flutter/release") return [`offline ${id}`];
    if (id.startsWith("android/")) return [`api-35 ${id}`];
    if (id.startsWith("flutter/")) {
      manual.add(id);
      return [`26-0 ${id}`];
    }
    return [`18-5 ${id}`, `26-0 ${id}`];
  });
  expect(selected.sort()).toEqual(expected.sort());
  expect(plan.manual.map(({ id }) => id).sort()).toEqual([...manual].sort());
  expect(installed.map((job) => job.runtime)).toEqual(["18-5", "26-0"]);
  expect(gate.jobs.find((job) => job.id === "android-device")?.instrumentation).toBe(true);
  const { needs, evidence } = coverage(gate);
  verifyCI(gate, needs, evidence, "sha");
  expect(() => verifyCI(gate, needs, coverage(workflowPlan([]).gate).evidence, "sha")).toThrow();
  const preview = execFileSync(
    process.execPath,
    [join(import.meta.dirname, "ci-changes.ts"), "--dry-run", "--release"],
    { encoding: "utf8" },
  );
  expect(JSON.parse(preview)).toMatchObject({
    release: true,
    jobs: gate.jobs,
    manual: plan.manual,
  });
});

test("selector changes run in the workspace while device execution and unknown changes keep fallback", () => {
  const selectors = ["changes", "matrix", "e2e"].flatMap((name) => [
    `scripts/ci-${name}.ts`,
    `scripts/ci-${name}.test.ts`,
  ]);
  const { gate } = workflowPlan(selectors);
  expect(gate.jobs).toEqual([]);
  expect(gate.required.typescript).toBe(true);
  for (const path of [
    "scripts/ci-android.sh",
    "scripts/ci-ios.sh",
    "scripts/ci-device.ts",
    "scripts/ci-evidence.ts",
    "scripts/ci-boot.ts",
    ".github/workflows/ci.yml",
    "unclassified.file",
    "protocol/schema/ui.ts",
    "packages/rpc/src/connection.ts",
  ]) {
    expect(devicePlan([...selectors, path]), path).toEqual(devicePlan([]));
  }
});

test("generator edits keep host and APK checks while each generated output selects its platform", () => {
  const generator = "protocol/codegen/targets.ts";
  const { gate, checks } = workflowPlan([generator]);
  expect(checks).toEqual(workflowPlan([]).checks);
  expect(gate.iosBridge).toBe("ios");
  expect(gate.jobs.map((job) => job.id)).toEqual(["android-apk"]);
  const android =
    "sdk/android/mobileuse-transport/src/main/kotlin/io/github/mimichunterz/mobileuse/transport/GeneratedTransport.kt";
  const kotlin = workflowPlan([generator, android]);
  expect(kotlin.mac).toEqual([]);
  expect(kotlin.installed).toEqual([]);
  expect(kotlin.gate.jobs.find((job) => job.id === "android-device")?.instrumentation).toBe(true);
  const swift = "sdk/ios/Sources/MobileUseTransport/GeneratedTransport.swift";
  const ios = workflowPlan([generator, swift]);
  expect(ios.gate.iosBridge).toBe("flutter-ios-26-0");
  expect(ios.gate.required["android-device"]).toBe(false);
  expect(runs(generator, android, swift)).toEqual(runs(android, swift));
  const transport = workflowPlan([swift]);
  expect(transport.gate).toMatchObject({
    required: { typescript: true, ios: true },
    snapshotReplay: true,
    iosBridge: "flutter-ios-26-0",
  });
  const protocol = runs("sdk/ios/Sources/MobileUseProtocol/GeneratedProtocol.swift");
  expect(runs(swift)).toEqual(protocol.filter((id) => !/ios\/(startup|logs)$/.test(id)));
  expect(runs(swift)).toEqual(
    expect.arrayContaining(["26-0 ios/eval", "18-5 ios/locate", "26-0 flutter/logs"]),
  );
  expect(
    runs(swift, "sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m", "e2e/ios/logs.e2e.ts"),
  ).toEqual(protocol);
  expect(devicePlan([swift, "protocol/schema/ui.ts"]).full).toBe(true);
});

test("SwiftUI readers retain native hosts while provider selection also covers Flutter", () => {
  const prefix = "sdk/ios/Sources/MobileUseUIKit/SwiftUI";
  const provider = `${prefix}Provider.swift`;
  const selected = runs(provider);
  expect(selected).toContain("26-0 flutter/catalog");
  expect(selected).toContain("18-5 ios/catalog");
  expect(selected).toContain("26-0 ios/catalog");
  expect(runs(`${prefix}NewReader.swift`)).toEqual(selected);
  for (const name of [
    "Runtime",
    "Parser",
    "AttributeGraph",
    "Identity",
    "Text",
    "Interactions",
    "Mounts",
  ]) {
    const file = `${prefix}${name}.swift`;
    const { gate } = workflowPlan([file]);
    expect(gate).toMatchObject({ required: { ios: true }, iosBridge: "ios", snapshotReplay: true });
    expect(runs(file), file).toEqual(selected.filter((id) => id !== "26-0 flutter/catalog"));
    expect(runs(file, provider)).toEqual(selected);
  }
});

test("CocoaPods source links keep bridge and link checks without broadening the SDK change", () => {
  const root = "sdk/flutter/mobileuse_flutter/ios/";
  const links = globSync(`${root}Native/**/*.{swift,h,m}`, {
    cwd: join(import.meta.dirname, ".."),
  });
  expect(links.length).toBeGreaterThan(0);
  expect(workflowPlan(links).gate).toMatchObject({
    required: { typescript: true, ios: true },
    iosBridge: "ios",
    jobs: [],
  });
  for (const path of [
    "sdk/ios/Sources/MobileUseUIKit/SwiftUIGestureRules.swift",
    "sdk/ios/Sources/MobileUseUIKit/SwiftUIParser.swift",
    "sdk/ios/Sources/MobileUseUIKit/UIKitRuntime.swift",
  ])
    expect(workflowPlan([...links, path])).toEqual(workflowPlan([path]));
  for (const file of [
    "mobileuse_flutter.podspec",
    "mobileuse_flutter/Sources/mobileuse_flutter/FlutterProvider.swift",
    "Native/MobileUseUIKit/Unknown.swift",
    "Native/config.json",
  ]) {
    expect(runs(...links, root + file), file).toContain("26-0 flutter/catalog");
  }
});

test("iOS Eval uses host and node helpers independently of the session fixture", () => {
  const fixture = "e2e/ios/fixture.ts";
  const nodes = "e2e/ios/nodes.ts";
  const host = "e2e/ios/host.ts";
  const evaluation = "e2e/ios/eval.e2e.ts";
  expect(runs(fixture)).not.toContain("26-0 ios/eval");
  expect(runs(nodes)).toContain("26-0 ios/eval");
  expect(runs(fixture, evaluation)).toEqual(runs(nodes));
  expect(runs(fixture, nodes)).toEqual(runs(nodes));
  expect(runs(fixture, host)).toEqual(runs(host));
  expect(runs(host)).toEqual(
    expect.arrayContaining([
      "18-5 ios/startup",
      "26-0 ios/startup",
      "26-0 ios/logs",
      "26-0 ios/eval",
    ]),
  );
  expect(runs(evaluation)).toEqual(["26-0 ios/eval"]);
  for (const path of [fixture, nodes]) {
    const selected = runs(path);
    expect(selected).toContain("18-5 ios/swipe");
    expect(selected).toContain("26-0 ios/session");
    expect(selected.some((id) => /\/(startup|logs)$/.test(id))).toBe(false);
    expect(runs(path, evaluation, "e2e/ios/startup.e2e.ts", "e2e/ios/logs.e2e.ts")).toEqual(
      runs(host),
    );
  }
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
  ["packages/cli/src/output.ts", ["typescript", "mac-host"]],
  ["packages/mobileuse-daemon/src/tree/tree-text.ts", ["typescript", "mac-host"]],
  ["packages/cli/src/bin.test.ts", ["typescript"]],
  ["packages/mobileuse-daemon/src/logs/platform.test.ts", ["typescript", "mac-host"]],
  ["packages/cli/skill/SKILL.md", ["typescript", "mac-host"]],
  ["e2e/ios/logs.e2e.ts", ["typescript", "simulator"]],
  ["e2e/android/locate-apk.e2e.ts", ["typescript", "apk"]],
  ["e2e/android/logs.e2e.ts", ["typescript", "android-device"]],
  ["sdk/ios/Tests/MobileUseCoreTests/Case.swift", ["typescript", "ios"]],
  ["sdk/flutter/mobileuse_flutter/test/catalog_test.dart", ["typescript", "flutter"]],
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

test("CLI dispatch installs the package offline and keeps both replays without fixed devices", () => {
  for (const path of [".agents/skills/mobileuse/SKILL.md", "packages/cli/src/bin.ts"]) {
    const { checks, plan } = workflowPlan([path]);
    expect(checks.tarball).toBe(true);
    expect(plan.jobs).toEqual([]);
  }
  for (const file of ["bin", "index", "execute", "call-daemon", "definitions/commands"]) {
    const { gate } = workflowPlan([`packages/cli/src/${file}.ts`]);
    expect(gate).toMatchObject({ jobs: [], snapshotReplay: true, oslogReplay: true });
  }
  const packaging = workflowPlan(["scripts/npm-pack.ts"]);
  expect(packaging.installed.map((row) => row.runtime)).toEqual(["18-5", "26-0"]);
  expect(packaging.checks.tarball).toBe(true);
  const argumentsOnly = [
    "commands/input",
    "definitions/input",
    "definitions/gestures",
    "commands/run",
    "definitions/run",
  ].map((file) => `packages/cli/src/${file}.ts`);
  for (const path of argumentsOnly) {
    const { checks, plan } = workflowPlan([path]);
    expect(checks.tarball, path).toBe(true);
    expect(plan.jobs, path).toEqual([]);
  }
  for (const path of [
    "scripts/npm-install.ts",
    "packages/cli/src/code-mode/runner.ts",
    "packages/mobileuse-daemon/src/input/input-dispatch.ts",
  ]) {
    const live = devicePlan([path]);
    expect(live.jobs.length, path).toBeGreaterThan(0);
    expect(devicePlan([...argumentsOnly, path])).toEqual(live);
  }
  const session = workflowPlan(["packages/mobileuse-daemon/src/server.ts"]);
  expect(session.checks.tarball).toBe(true);
  expect(session.installed).toEqual([]);
  const actual = runs("packages/mobileuse-daemon/src/server.ts");
  expect(actual).toContain("18-5 ios/reconnect");
  expect(actual).toContain("26-0 ios/reconnect");
  expect(actual).toContain("api-35 android/forwards");
  expect(actual).not.toContain("api-35 android/run");
  expect(actual).not.toContain("26-0 flutter/run-input");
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
          snapshotReplay: name === "mac-host" && gate.snapshotReplay ? "success" : "skipped",
          oslogReplay: name === "mac-host" && gate.oslogReplay ? "success" : "skipped",
          swiftSnippet: name === "mac-host" && gate.swiftSnippet ? "success" : "skipped",
          dartSnippet: name === "mac-host" && gate.dartSnippet ? "success" : "skipped",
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

test("Flutter control projection keeps all widget versions, and engine work still selects devices", () => {
  const rules = "sdk/flutter/mobileuse_flutter/lib/src/control_semantics.dart";
  const runtime = "sdk/flutter/mobileuse_flutter/lib/mobileuse_flutter.dart";
  const { gate, checks } = workflowPlan([rules]);
  expect(gate.jobs).toEqual([]);
  expect(gate.required.flutter).toBe(true);
  expect(checks.dart).toBe(true);
  expect(gate.versions).toEqual(["3.35.0", "3.47.6", "3.50.3"]);
  expect(runs(rules, runtime)).toEqual(runs(runtime));
  expect(runs(runtime)).toContain("26-0 flutter/catalog");
  expect(devicePlan([rules, runtime]).manual).toContainEqual(
    expect.objectContaining({ id: "flutter/catalog", host: "flutter-android" }),
  );
});

test("JVM semantics run without an emulator only for the two isolated production files", () => {
  const source = (module: string, file: string) =>
    `sdk/android/mobileuse-${module}/src/main/kotlin/io/github/mimichunterz/mobileuse/${module}/${file}.kt`;
  const view = source("sdk", "ViewSemantics");
  const compose = source("compose", "ComposeSemantics");
  for (const paths of [[view], [compose], [view, compose]]) {
    const { gate } = workflowPlan(paths);
    expect(gate.jobs).toEqual([]);
    expect(gate.required.android).toBe(true);
    expect(gate.required["android-device"]).toBe(false);
  }
  for (const platform of [
    source("sdk", "A11ySupport"),
    source("sdk", "ViewProvider"),
    source("compose", "ComposeProvider"),
    source("compose", "ModifierActions"),
    source("sdk", "OtherViewSemantics"),
    "sdk/android/mobileuse-sdk/build.gradle.kts",
    view.replace("/main/", "/androidTest/"),
  ]) {
    const current = devicePlan([platform]);
    expect(current.jobs.find((job) => job.id === "android-device")?.instrumentation, platform).toBe(
      true,
    );
    expect(devicePlan([view, compose, platform]).jobs).toEqual(current.jobs);
  }
  expect(devicePlan([view, "unknown/location"]).full).toBe(true);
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

test("Dart Eval runs the complete Flutter Eval suite and inputs that evaluate bindings", () => {
  const dir = "packages/mobileuse-daemon/src/eval/";
  const dart = `${dir}dart.ts`;
  const expected = ["dual 双引擎坐标", "remount 重新挂载视图"];
  const files = [
    "dart",
    "flutter",
    "flutter-bridge",
    "flutter-frontend",
    "flutter-kernel",
    "flutter-toolchain",
    "flutter-vm",
  ].map((file) => `${dir}${file}.ts`);
  for (const paths of [...files.map((path) => [path]), files]) {
    const plan = devicePlan(paths);
    expect(plan.jobs).toMatchObject([
      {
        id: "flutter-ios-26-0",
        batches: [{ suites: ["eval"] }, { suites: ["input"], only: expected }],
      },
    ]);
    expect(plan.jobs[0]?.batches[0]?.only).toBeUndefined();
    expect(plan.manual).toMatchObject([
      { host: "flutter-android", id: "flutter/eval" },
      { host: "flutter-android", id: "flutter/input" },
    ]);
  }
  for (const path of [
    "e2e/flutter/input.e2e.ts",
    "e2e/flutter/fixture.ts",
    "demos/flutter/scenarios.json",
    "packages/mobileuse-daemon/src/input/simulator-input.ts",
    `${dir}flutter-new.ts`,
    "unknown.file",
  ]) {
    const input = devicePlan([dart, path])
      .jobs.flatMap((job) => job.batches)
      .find((batch) => batch.app === "flutter" && batch.suites.includes("input"));
    expect(input, path).toBeDefined();
    expect(input?.only, path).toBeUndefined();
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

test("host-only log and Eval rules do not suppress the checks for live readers", () => {
  const src = "packages/mobileuse-daemon/src/";
  const rules = [
    ...[
      "logs/android-logcat",
      "eval/comments",
      "eval/pending",
      "eval/swift-parser",
      "eval/dart-parser",
      "input/input-display",
      "discovery/shared-task",
    ].map((name) => `${src}${name}.ts`),
    ...[
      "commands/eval",
      "commands/find",
      "commands/input",
      "commands/run",
      "definitions/eval",
      "definitions/logs",
      "definitions/gestures",
      "definitions/tree",
    ].map((name) => `packages/cli/src/${name}.ts`),
    "packages/mobileuse-daemon/test/fixtures/logcat/api-37.bin.gz",
    "packages/mobileuse-daemon/test/fixtures/logcat/samples.json",
  ];
  const { gate } = workflowPlan(rules);
  expect(gate.required.typescript).toBe(true);
  expect(gate.jobs).toEqual([]);
  expect(workflowPlan(["packages/cli/src/definitions/logs.ts"]).gate.oslogReplay).toBe(true);
  for (const live of [
    "logs/android",
    "logs/ios",
    "logs/query",
    "discovery/adb-backend",
    "discovery/simctl-backend",
    "eval/swift",
    "eval/dart",
    "eval/ios",
    "eval/android",
    "eval/lldb-dap",
    "eval/flutter-vm",
    "eval/kotlin",
    "input/adb-input",
    "input/simulator-input",
    "input/track-progress",
  ]) {
    const path = `${src}${live}.ts`;
    expect(runs(path).length, path).toBeGreaterThan(0);
    expect(devicePlan([...rules, path])).toEqual(devicePlan([path]));
  }
});

test.each([
  ["swift-parser", true, false],
  ["dart-parser", false, true],
  ["check-snippets", true, true],
  ["comments", true, true],
] as const)("requires a matching host compiler receipt for %s", (file, swift, dart) => {
  const { gate } = workflowPlan([`packages/mobileuse-daemon/src/eval/${file}.ts`]);
  expect(gate).toMatchObject({
    jobs: [],
    required: { typescript: true, "mac-host": true },
    swiftSnippet: swift,
    dartSnippet: dart,
  });
  const { needs, evidence } = coverage(gate);
  verifyCI(gate, needs, evidence, "sha");
  for (const step of ["swiftSnippet", "dartSnippet"] as const) {
    if (!gate[step]) continue;
    const host = coverage(gate).needs["mac-host"];
    if (!host) throw new Error("Missing mac-host");
    host.outputs[step] = "skipped";
    expect(() => verifyCI(gate, { ...needs, "mac-host": host }, evidence, "sha")).toThrow(step);
  }
});

test("iOS log replay checks the native plist on macOS without replacing live reads", () => {
  const dir = "packages/mobileuse-daemon/";
  const reader = `${dir}src/logs/ios.ts`;
  for (const file of [
    "src/logs/ios-events.ts",
    "test/fixtures/oslog/console-26.0.1.ndjson.gz",
    "test/fixtures/oslog/console-18.5.plist.gz",
    "test/fixtures/oslog/samples.json",
    "test/log-replay.ts",
    "test/oslog-replay.test.ts",
  ]) {
    expect(runs(dir + file)).toEqual([]);
    expect(runs(dir + file, reader)).toEqual(runs(reader));
    const { gate } = workflowPlan([dir + file]);
    expect(gate.oslogReplay, file).toBe(true);
    expect(gate.required["mac-host"]).toBe(true);
    expect(gate.snapshotReplay).toBe(false);
    const { needs, evidence } = coverage(gate);
    verifyCI(gate, needs, evidence, "sha");
    const host = needs["mac-host"];
    if (!host) throw new Error("Missing mac-host");
    host.outputs.oslogReplay = "skipped";
    expect(() => verifyCI(gate, needs, evidence, "sha")).toThrow(/iOS log replay/);
  }
  expect(workflowPlan([reader]).gate.oslogReplay).toBe(true);
  expect(workflowPlan([]).gate.oslogReplay).toBe(true);
  expect(workflowPlan([`${dir}src/logs/android-logcat.ts`]).gate.required["mac-host"]).toBe(false);
});

test("offline iOS replay requires its own successful host step, independent of device results", () => {
  const fixture = "sdk/ios/Tests/SnapshotReplay/gestures-18.5.json.gz";
  const platform = "sdk/ios/Sources/MobileUseUIKit/SwiftUIRuntime.swift";
  const rules = "sdk/ios/Sources/MobileUseUIKit/SwiftUIGestureRules.swift";
  const format = "sdk/ios/Sources/MobileUseUIKit/SwiftUITextFormat.swift";
  const reader = "sdk/ios/Sources/MobileUseUIKit/SwiftUIText.swift";
  const find = "packages/mobileuse-daemon/src/snapshot/find.ts";
  const frames = "sdk/ios/Tests/SnapshotReplay/swiftui-26.0.1.jsonl.gz";
  const planning = ["input-gesture", "tap-point", "swipe", "tracks"].map(
    (name) => `packages/mobileuse-daemon/src/input/${name}.ts`,
  );
  const onlyPlanning = workflowPlan(planning);
  expect(onlyPlanning.gate.iosBridge).toBeNull();
  expect(onlyPlanning.gate.required.ios).toBe(false);
  for (const backend of ["adb-input", "simulator-input", "track-progress"]) {
    const path = `packages/mobileuse-daemon/src/input/${backend}.ts`;
    expect(runs(...planning, path)).toEqual(runs(path));
  }
  const hostOnly = [
    ...planning,
    "e2e/ios/gestures.ts",
    "e2e/ios/swiftui.ts",
    "e2e/ios/layout.ts",
    "packages/cli/src/commands/find.ts",
    "packages/mobileuse-daemon/src/input/input-display.ts",
    format,
    find,
    frames,
    rules,
    fixture,
    "packages/mobileuse-daemon/src/snapshot/changes.ts",
    "packages/mobileuse-daemon/src/tree/tree-diff.ts",
    "sdk/ios/Sources/MobileUseUIKit/WindowSelection.swift",
    "sdk/ios/Tests/SnapshotReplay/layout-26.5.jsonl.gz",
  ];
  for (const path of hostOnly) {
    expect(runs(path)).toEqual([]);
    expect(runs(path, reader)).toEqual(runs(reader));
    expect(runs(path, "e2e/android/input.e2e.ts")).toContain("api-35 android/input");
  }
  expect(runs(reader)).toContain("26-0 ios/session");
  expect(runs("e2e/ios/gesture-points.ts")).toEqual(["26-0 ios/catalog", "26-0 ios/swiftui-tap"]);
  expect(runs("e2e/ios/layout-frame.ts")).toEqual(["26-0 ios/layout"]);
  const uikit = "sdk/ios/Sources/MobileUseUIKit/UIKitRuntime.swift";
  expect(runs(uikit)).toEqual(
    expect.arrayContaining(["26-0 ios/layout", "26-0 ios/pages", "26-0 ios/controls"]),
  );
  expect(runs(...hostOnly)).toEqual([]);
  expect(runs(...hostOnly, uikit)).toEqual(runs(uikit));
  expect(runs(rules, platform)).toEqual(runs(platform));
  expect(runs(rules, "unknown/location")).not.toEqual([]);
  expect(runs(rules, "packages/mobileuse-daemon/native/indigo.m")).toContain("26-0 ios/input");
  expect(runs(fixture, platform)).toEqual(runs(platform));
  expect(runs(platform)).toEqual(expect.arrayContaining(["18-5 ios/catalog", "26-0 ios/catalog"]));
  for (const paths of [
    ...hostOnly.map((path) => [path]),
    [uikit],
    ["e2e/ios/layout-frame.ts"],
    ["demos/ios/Sources/Host/SwiftUILayout.swift"],
    [reader],
    [find, platform],
    ["demos/ios/Sources/Host/SwiftUISample.swift"],
    ["packages/snapshot-test/src/index.ts"],
    [rules, platform],
    [fixture, platform],
    ["e2e/ios/gesture-points.ts"],
    ["packages/mobileuse-daemon/src/tree/tree-units.ts"],
    ["unknown/location"],
    [".github/workflows/ci.yml"],
    ["VERSION"],
    [],
  ]) {
    const { gate } = workflowPlan(paths);
    expect(gate.snapshotReplay, paths.join()).toBe(true);
    expect(gate.required["mac-host"]).toBe(true);
    const { needs, evidence } = coverage(gate);
    verifyCI(gate, needs, evidence, "sha");
    const host = needs["mac-host"];
    if (!host) throw new Error("Missing mac-host");
    host.outputs.snapshotReplay = "skipped";
    expect(() => verifyCI(gate, needs, evidence, "sha")).toThrow(/snapshot replay/);
  }
});
