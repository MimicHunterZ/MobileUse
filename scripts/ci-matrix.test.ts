import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { parse } from "yaml";
import { type Gate, workflowPlan } from "./ci-changes.ts";
import { suiteIds } from "./ci-e2e.ts";
import { type Evidence, verifyCI } from "./ci-evidence.ts";
import { devicePlan, macMatrix } from "./ci-matrix.ts";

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

test("transition adds new coverage to the previous gate", () => {
  const paths = ["e2e/ios/logs.e2e.ts"];
  const union = workflowPlan(paths).plan;
  expect(union.jobs.map((j) => j.id)).toEqual(
    expect.arrayContaining(["ios-18-5-locate", "ios-26-0-input", "ios-26-0-logs"]),
  );
  const targeted = workflowPlan(paths, false);
  expect(targeted.mac.map((j) => j.id)).toEqual(["ios-26-0-logs"]);
  expect(targeted.installed).toEqual([]);
  expect(targeted.gate.required["mac-host"]).toBe(false);
});

function coverage(gate: Gate) {
  const needs = Object.fromEntries(
    Object.entries(gate.required).map(([name, active]) => [
      name,
      { result: active ? "success" : "skipped" },
    ]),
  );
  const evidence: Evidence[] = [
    ...gate.jobs.map((job) => ({
      id: job.id,
      revision: "sha",
      runtime: job.runtime,
      instrumentation: job.instrumentation,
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
