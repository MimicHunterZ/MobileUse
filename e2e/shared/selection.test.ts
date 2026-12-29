import { join } from "node:path";
import { expect, test, vi } from "vitest";
import {
  checkSelection,
  collectTests,
  counts,
  exactPattern,
  readBatch,
  verifyIOSVersion,
  verifyResults,
} from "./selection.ts";

const createVitest = vi.hoisted(() => vi.fn());
vi.mock("vitest/node", async (original) => ({
  parseCLI: (await original<typeof import("vitest/node")>()).parseCLI,
  createVitest,
}));

const root = process.cwd();
const file = "e2e/ios/session.e2e.ts";
const other = "e2e/ios/identity.e2e.ts";
const expected = [{ file, name: "session > query (1)" }];
const plan = { app: "ios", platform: "ios", suites: ["session"], only: ["session > query (1)"] };

test("only selected tests contribute tags, without changing receipt identities", async () => {
  const selected = {
    fullName: "renamed > row (1)",
    tags: [],
    result: () => ({ state: "pending" }),
  };
  const native = { fullName: "renamed > row (2)", tags: ["android-kotlin"] };
  const tests = [selected, { ...native, result: () => ({ state: "skipped" }) }];
  const module = {
    relativeModuleId: "renamed.e2e.ts",
    errors: () => [],
    children: { allTests: () => tests, allSuites: () => [] },
  };
  const collect = vi.fn().mockResolvedValue({ testModules: [module], unhandledErrors: [] });
  const close = vi.fn();
  createVitest.mockResolvedValue({ collect, close });
  const pattern = exactPattern([selected.fullName]);
  const filters = [module.relativeModuleId, "-t", pattern];
  expect(await collectTests(filters)).toEqual([
    { file: module.relativeModuleId, name: selected.fullName, tags: [] },
  ]);
  expect(createVitest.mock.calls.at(-1)?.[0]).toMatchObject({
    watch: false,
    testNamePattern: pattern,
  });
  expect(collect).toHaveBeenCalledWith([module.relativeModuleId], { staticParse: false });
  expect(close).toHaveBeenCalledOnce();
  tests[1] = { ...native, result: selected.result };
  expect((await collectTests([module.relativeModuleId]))[1]?.tags).toEqual(["android-kotlin"]);
  expect(close).toHaveBeenCalledTimes(2);
});

test("collection reports worker, module and nested suite errors and always closes Vitest", async () => {
  const errors = [new Error("worker"), new Error("module"), new Error("suite")];
  const module = {
    errors: () => [errors[1]],
    children: { allTests: () => [], allSuites: () => [{ errors: () => [errors[2]] }] },
  };
  const close = vi.fn();
  createVitest.mockResolvedValue({
    collect: async () => ({ testModules: [module], unhandledErrors: [errors[0]] }),
    close,
  });
  await expect(collectTests([file])).rejects.toMatchObject({ errors });
  expect(close).toHaveBeenCalledOnce();
});

test("matches the reported iOS version to the selected runtime, including patch releases", () => {
  verifyIOSVersion("18-5", "18.5");
  verifyIOSVersion("26-0", "26.0");
  verifyIOSVersion("26-0", "26.0.1");
  for (const other of [undefined, "", "26", "26.0.", "26.0x", "26.0.1.2", "26.01", "26.1", "18.5"])
    expect(() => verifyIOSVersion("26-0", other)).toThrow(/Wrong simulator runtime/);
});

test("plans have an exact host, file and test set", () => {
  const batch = readBatch(plan, "ios", "ios");
  const regex = new RegExp(exactPattern(plan.only));
  expect(regex.test("session > query (1)")).toBe(true);
  expect(regex.test("session > query (1) again")).toBe(false);
  expect(regex.test("session > query 1")).toBe(false);
  expect(() => readBatch(plan, "flutter", "ios")).toThrow(/host mismatch/);
  expect(() => readBatch(plan, "ios", "android")).toThrow(/host mismatch/);
  expect(() => readBatch({ ...plan, only: [] }, "ios", "ios")).toThrow();
  expect(() => readBatch({ ...plan, suites: ["session", "identity"] }, "ios", "ios")).toThrow();
  expect(() => readBatch({ ...plan, filter: "other" }, "ios", "ios")).toThrow();
  checkSelection(expected, [file], batch.only);
  expect(() => checkSelection([], [file])).toThrow(/No tests/);
  expect(() => checkSelection(expected, [file, other])).toThrow(/suite/);
  expect(() => checkSelection([...expected, ...expected], [file])).toThrow(/Duplicate/);
  expect(() => checkSelection(expected, [file], [...plan.only, "missing"])).toThrow(/test/);
});

test("a pass in one file cannot hide a missing, skipped, duplicate or substituted assertion", () => {
  const assertion = { title: "query (1)", ancestorTitles: ["session"], status: "passed" };
  const suite = { name: join(root, file), status: "passed", assertionResults: [assertion] };
  const result = { numPassedTests: 1, testResults: [suite] };
  const verify = (data = result, filtered = false) => verifyResults(root, expected, data, filtered);
  expect(verify()).toEqual(expected);
  const skipped = { ...assertion, title: "other", status: "skipped" };
  const extra = { ...result, testResults: [{ ...suite, assertionResults: [assertion, skipped] }] };
  expect(() => verify(extra)).toThrow();
  expect(verify(extra, true)).toEqual(expected);
  for (const data of [
    { ...result, testResults: [] },
    { ...result, testResults: [suite, suite] },
    { ...result, testResults: [{ ...suite, name: join(root, other) }] },
    { ...result, testResults: [{ ...suite, status: "failed" }] },
    {
      ...result,
      testResults: [{ ...suite, assertionResults: [{ ...assertion, title: "replacement" }] }],
    },
    {
      numPassedTests: 0,
      testResults: [{ ...suite, assertionResults: [{ ...assertion, status: "skipped" }] }],
    },
    { numPassedTests: 2, testResults: [{ ...suite, assertionResults: [assertion, assertion] }] },
  ])
    expect(() => verify(data, true)).toThrow();
});

test("summaries distinguish missing or duplicated planned results from filtered-out tests", () => {
  const ids = ["pass", "fail", "skip", "missing", "duplicate"].map((name) => ({ file, name }));
  const assertion = (title: string, status: string) => ({ title, status, ancestorTitles: [] });
  const results = {
    numPassedTests: 3,
    testResults: [
      {
        name: join(root, file),
        status: "failed",
        assertionResults: [
          assertion("pass", "passed"),
          assertion("fail", "failed"),
          assertion("skip", "skipped"),
          assertion("duplicate", "passed"),
          assertion("duplicate", "passed"),
          assertion("unselected", "skipped"),
        ],
      },
    ],
  };
  expect(counts(root, ids, results)).toEqual([
    { file, planned: 5, passed: 1, failed: 1, skipped: 1, missing: 1, duplicate: 1 },
  ]);
  expect(counts(root, ids)[0]?.missing).toBe(5);
});
