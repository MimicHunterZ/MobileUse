import { execFileSync } from "node:child_process";
import { copyFileSync, globSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseSync } from "rolldown/utils";
import { expect, onTestFinished, test } from "vitest";
import { workflowPlan } from "../../scripts/ci-changes.ts";
import { planE2E, suiteIds } from "../../scripts/ci-e2e.ts";
import { suitePlan } from "../suites.ts";
import { iosBatchSetup, oncePerRun } from "./run.ts";
import { measure } from "./timing.ts";

const root = resolve(import.meta.dirname, "../..");

test("every suite file has exactly one entry, selected on direct changes", () => {
  const files = globSync("e2e/*/*.e2e.ts", { cwd: root }).sort();
  expect(files).toEqual(suiteIds.map((id) => `e2e/${id}.e2e.ts`).sort());
  for (const id of suiteIds) {
    const file = `e2e/${id}.e2e.ts`;
    expect(planE2E([file])).toEqual({ full: false, affected: [{ id, paths: [file] }] });
  }
});

test("default, full, offline and multi-device plans work before discovery", () => {
  function dry(...args: string[]) {
    return JSON.parse(
      execFileSync(process.execPath, ["e2e/run.ts", "test", ...args, "--dry-run"], {
        cwd: root,
        encoding: "utf8",
      }),
    );
  }
  expect(dry("ios").selected).toEqual([
    "catalog",
    "controls",
    "eval",
    "layout",
    "logs",
    "mixed",
    "session",
    "swiftui-tap",
  ]);
  expect(dry("ios", "--full")).toMatchObject({ requiresPair: true, isolation: true });
  expect(dry("ios", "--suite", "package")).toMatchObject({
    requiresPair: false,
  });
  expect(dry("ios", "--suite", "locate", "--suite", "logs").selected).toEqual(["locate", "logs"]);
  expect(dry("android", "--suite", "locate-apk").offline).toBe(true);
  expect(dry("android", "--full").selected).toContain("locate-apk");
  expect(dry("flutter", "--platform", "android", "--suite", "release").offline).toBe(true);
  expect(dry("flutter", "--platform", "ios", "--full").selected).not.toContain("release");
  expect(() => suitePlan("flutter", "ios", ["release"])).toThrow(/Available suites/);
  expect(() => suitePlan("android", "android", ["input", "input"])).toThrow(/Duplicate/);
  expect(() => suitePlan("ios", "ios", ["../android/logs"])).toThrow(/Available suites/);
}, 15000);

test("unions shared dependencies, records causes and preserves explicit targets in full CI", () => {
  const file = "e2e/shared/logs.ts";
  const log = "e2e/ios/logs.e2e.ts";
  expect(planE2E([file, log, log, "docs/cli.md"])).toEqual({
    full: false,
    affected: [
      { id: "android/logs", paths: [file] },
      { id: "flutter/logs", paths: [file] },
      { id: "ios/logs", paths: [file, log] },
    ],
  });
  expect(planE2E(["e2e/input.ts", "e2e/flutter/locate.e2e.ts"]).affected.map((e) => e.id)).toEqual([
    "android/input",
    "flutter/locate",
    "ios/lifecycle",
  ]);
  expect(planE2E(["VERSION", log])).toEqual({
    full: true,
    affected: [{ id: "ios/logs", paths: [log] }],
  });
  for (const paths of [
    [],
    ["e2e/ios/new.e2e.ts"],
    [".github/workflows/ci.yml"],
    ["protocol/schema/ui.ts"],
    ["new/tool.md"],
  ])
    expect(planE2E(paths).full).toBe(true);
});

test("failed phases leave their duration and do not swallow the cause", () => {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-timing-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  expect(measure(dir, "build", () => 42)).toBe(42);
  expect(() =>
    measure(dir, "install", () => {
      throw new Error("injected");
    }),
  ).toThrow("injected");
  const phases = readFileSync(join(dir, "timings.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(phases).toMatchObject([
    { name: "build", ok: true, ms: expect.any(Number) },
    { name: "install", ok: false, ms: expect.any(Number) },
  ]);
});

test("Code Mode rebuilds Demo after Pages, while reconnect can reuse Geometry", () => {
  function setup(paths: string[]) {
    const { gate } = workflowPlan(paths);
    const native = gate.jobs.find((job) => job.runtime === "26-0" && job.batches[0]?.app === "ios");
    return native?.batches.map(({ suites }, index) => ({
      suites,
      directory: iosBatchSetup("job", index, suites),
    }));
  }
  const script = "packages/cli/src/code-mode/runner.ts";
  expect(setup([script, "e2e/ios/pages.e2e.ts"])?.slice(0, 2)).toEqual([
    { suites: ["pages"], directory: "job" },
    { suites: ["eval"], directory: undefined },
  ]);
  expect(setup(["e2e/ios/input.e2e.ts", "e2e/ios/reconnect.e2e.ts"])).toEqual([
    { suites: ["input"], directory: "job" },
    { suites: ["reconnect"], directory: "job" },
  ]);
});

test("only completed setup is reused across batches in the same job", () => {
  const root = mkdtempSync(join(tmpdir(), "mobileuse-setup-"));
  const key = "MOBILEUSE_E2E_RUN_DIR";
  const previous = process.env[key];
  onTestFinished(() => {
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
    rmSync(root, { recursive: true, force: true });
  });
  const source = join(root, "source");
  const job = mkdtempSync(join(root, "job-"));
  function batch(shared?: string) {
    const run = mkdtempSync(join(root, "run-"));
    process.env[key] = run;
    const prepare = () => copyFileSync(source, join(root, "product"));
    oncePerRun("build", prepare, shared);
    oncePerRun("build", prepare, shared);
    return JSON.parse(readFileSync(join(run, "timings.jsonl"), "utf8"));
  }
  expect(() => batch(job)).toThrow(/ENOENT/);
  writeFileSync(source, "product");
  expect(batch(job)).toMatchObject({ name: "build", ok: true });
  rmSync(source);
  expect(batch(job)).toMatchObject({ name: "build", ok: true, detail: "reused" });
  expect(() => batch(mkdtempSync(join(root, "job-")))).toThrow(/ENOENT/);
  expect(() => batch()).toThrow(/ENOENT/);
});

test("shared fixtures require their consumers and replayed assertions require the replay entry", () => {
  const replayed: Record<string, string[]> = {
    "e2e/ios/gestures.ts": ["ios/catalog", "ios/swiftui-tap"],
    "e2e/ios/swiftui.ts": ["ios/session"],
    "e2e/ios/layout.ts": ["ios/layout"],
  };
  const dependencies = new Map<string, string[]>();
  function imports(file: string) {
    const cached = dependencies.get(file);
    if (cached) return cached;
    const { module, errors } = parseSync(file, readFileSync(join(root, file), "utf8"));
    expect(errors, file).toEqual([]);
    const paths = [
      ...module.staticImports.map((node) => node.moduleRequest.value),
      ...module.staticExports.flatMap((node) =>
        node.entries.map((item) => item.moduleRequest?.value),
      ),
    ].flatMap((name) =>
      name?.startsWith(".") && name.endsWith(".ts") ? [join(dirname(file), name)] : [],
    );
    dependencies.set(file, paths);
    return paths;
  }
  for (const id of suiteIds) {
    const visited = new Set<string>();
    const visit = (file: string) => {
      for (const dependency of imports(file)) {
        if (!dependency.startsWith("e2e/") || visited.has(dependency)) continue;
        visited.add(dependency);
        // Only the optional HTML export uses this module.
        if (dependency === "e2e/review.ts") continue;
        const plan = planE2E([dependency]);
        if (replayed[dependency]?.includes(id)) {
          expect(imports("sdk/ios/Tests/SnapshotReplay/check.mjs")).toContain(dependency);
          expect(workflowPlan([dependency]).gate.snapshotReplay).toBe(true);
        } else if (!plan.full)
          expect(
            plan.affected.map((item) => item.id),
            dependency,
          ).toContain(id);
        visit(dependency);
      }
    };
    visit(`e2e/${id}.e2e.ts`);
  }
});
