import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { relative } from "node:path";
import { pathToFileURL } from "node:url";
import type { Demo, Platform } from "./scenarios.ts";

export interface Batch {
  app: Demo;
  platform: Platform;
  suites: string[];
  // A subset is always relative to one file. Match whole Vitest names, never fragments.
  only?: string[];
}

// CoreSimulator's iOS-26-0 runtime can boot a 26.0.1 system image. The matrix
// identifies a major/minor pair, while the device reports its full OS version.
export function verifyIOSVersion(runtime: string, version: unknown) {
  const parts = typeof version === "string" && /^(\d+)\.(\d+)(?:\.\d+)?$/.exec(version);
  assert(
    parts && `${parts[1]}-${parts[2]}` === runtime,
    `Wrong simulator runtime: expected iOS-${runtime}, got ${version}`,
  );
}

export function readBatch(value: unknown, app: Demo, platform: Platform): Batch {
  assert(value && typeof value === "object" && !Array.isArray(value), "Invalid E2E plan");
  const batch = value as Batch;
  assert(Object.keys(batch).every((key) => ["app", "platform", "suites", "only"].includes(key)));
  assert(batch.app === app && batch.platform === platform, "E2E plan host mismatch");
  const names = (list: unknown) =>
    Array.isArray(list) &&
    list.length > 0 &&
    list.every((name) => typeof name === "string" && name.trim()) &&
    new Set(list).size === list.length;
  assert(names(batch.suites), "Invalid suite list");
  if ("only" in batch)
    assert(batch.suites.length === 1 && names(batch.only), "Invalid test subset");
  return batch;
}

export function exactPattern(names: string[]) {
  const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return `^(?:${escaped.join("|")})$`;
}

export interface Registration {
  file: string;
  name: string;
}
interface CollectedTest extends Registration {
  tags: string[];
}
interface TestFile {
  name: string;
  status: string;
  assertionResults: { title: string; ancestorTitles: string[]; status: string }[];
}
export interface Results {
  testResults: TestFile[];
  numPassedTests: number;
}

export const vitestArgs = ["--config", "e2e/vitest.config.ts", "--allowOnly=false"];

// Keep collection in a separate process with the same environment as the test run.
export function collect(root: string, env: NodeJS.ProcessEnv, filters: string[]) {
  const json = execFileSync(process.execPath, [import.meta.filename, ...filters], {
    cwd: root,
    env,
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
  });
  return JSON.parse(json) as CollectedTest[];
}

// `vitest list --json` omits tags. Use the same dynamic collection API as the CLI.
export async function collectTests(filters: string[]) {
  const { createVitest, parseCLI } = await import("vitest/node");
  const { filter, options } = parseCLI(["vitest", "run", ...vitestArgs, ...filters]);
  const vitest = await createVitest({ ...options, watch: false }, {}, { stdout: process.stderr });
  try {
    const { testModules, unhandledErrors } = await vitest.collect(filter, { staticParse: false });
    const errors = [...unhandledErrors];
    const tests: CollectedTest[] = [];
    for (const module of testModules) {
      for (const suite of [module, ...module.children.allSuites()]) errors.push(...suite.errors());
      for (const test of module.children.allTests()) {
        const result = test.result();
        if (result.state === "skipped") continue;
        if (result.state === "failed") errors.push(...result.errors);
        tests.push({ file: module.relativeModuleId, name: test.fullName, tags: test.tags });
      }
    }
    if (errors.length) throw new AggregateError(errors, "E2E collection failed");
    return tests;
  } finally {
    await vitest.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  console.log(JSON.stringify(await collectTests(process.argv.slice(2))));
}

export function testKeys(tests: Registration[]) {
  return tests.map(({ file, name }) => JSON.stringify([file, name])).sort();
}

export function checkSelection(expected: Registration[], files: string[], only?: string[]) {
  assert(expected.length, "No tests matched the selection");
  assert(
    expected.every(
      ({ file, name }) => typeof file === "string" && typeof name === "string" && name.trim(),
    ),
    "Invalid E2E registration",
  );
  const ids = testKeys(expected);
  assert.equal(new Set(ids).size, ids.length, "Duplicate E2E registration");
  if (files.length) {
    assert.deepEqual(
      [...new Set(expected.map((test) => test.file))].sort(),
      files.toSorted(),
      "Missing or unexpected suite",
    );
  }
  if (only)
    assert.deepEqual(
      expected.map((test) => test.name).sort(),
      only.toSorted(),
      "Missing or unexpected test",
    );
}

export function counts(root: string, expected: Registration[], results?: Results) {
  const statuses = new Map<string, string[]>();
  for (const entry of results?.testResults ?? []) {
    const file = relative(root, entry.name);
    for (const row of entry.assertionResults) {
      const name = [...row.ancestorTitles, row.title].join(" > ");
      const key = JSON.stringify([file, name]);
      const group = statuses.get(key) ?? [];
      group.push(row.status);
      statuses.set(key, group);
    }
  }
  return [...new Set(expected.map((test) => test.file))].map((file) => {
    const planned = expected.filter((t) => t.file === file);
    const totals = {
      file,
      planned: planned.length,
      passed: 0,
      failed: 0,
      skipped: 0,
      missing: 0,
      duplicate: 0,
    };
    for (const key of testKeys(planned)) {
      const actual = statuses.get(key);
      if (!actual) totals.missing++;
      else if (actual.length > 1) totals.duplicate++;
      else if (actual[0] === "passed") totals.passed++;
      else if (actual[0] === "skipped" || actual[0] === "pending") totals.skipped++;
      else totals.failed++;
    }
    return totals;
  });
}

export function verifyResults(
  root: string,
  expected: Registration[],
  results: Results,
  filtered: boolean,
) {
  const passed: Registration[] = [];
  const seen = new Set<string>();
  for (const entry of results.testResults) {
    const file = relative(root, entry.name);
    assert(!seen.has(file), `Duplicate E2E file: ${file}`);
    seen.add(file);
    if (
      filtered &&
      entry.status === "skipped" &&
      entry.assertionResults.every((a) => a.status === "skipped")
    )
      continue;
    assert.equal(entry.status, "passed", file);
    for (const assertion of entry.assertionResults) {
      if (filtered && assertion.status === "skipped") continue;
      const name = [...assertion.ancestorTitles, assertion.title].join(" > ");
      assert.equal(assertion.status, "passed", `${file}: ${name}`);
      passed.push({ file, name });
    }
  }
  assert.equal(results.numPassedTests, passed.length, "Inconsistent E2E result total");
  assert.deepEqual(
    testKeys(passed),
    testKeys(expected),
    "Executed E2E tests differ from collection",
  );
  return passed;
}
