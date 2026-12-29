import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { CLI } from "./cli.ts";
import { copyKotlin, externalKotlin, flutterNativeEval, withKotlin } from "./kotlin.ts";

const spawnSync = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  spawnSync,
}));

const native = { file: "e2e/android/eval.e2e.ts", name: "Kotlin" };
const routing = { file: "e2e/flutter/eval.e2e.ts", name: flutterNativeEval };
const logs = { file: "e2e/flutter/logs.e2e.ts", name: "host logs" };

let dir: string;
let seed: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "mobileuse-kotlin-"));
  vi.stubEnv("MOBILEUSE_E2E_RUN_DIR", dir);
  onTestFinished(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });
  spawnSync.mockReset().mockImplementation((_, args, options) => {
    expect(args).toEqual([CLI, "setup", "android"]);
    expect(options.timeout).toBe(1_800_000);
    seed = options.env.MOBILEUSE_HOME;
    const path = join(seed, "toolchains/kotlin/1");
    const lib = join(path, "lib");
    mkdirSync(lib, { recursive: true });
    mkdirSync(join(path, "snippet"));
    writeFileSync(join(lib, "kotlin-compiler-embeddable-1.jar"), "compiler");
    writeFileSync(join(lib, "kotlin-stdlib-1.jar"), "stdlib");
    const data = { path, compilerVersion: "1", android: "/sdk/platforms/android-35/android.jar" };
    return { status: 0, stdout: JSON.stringify({ data }), stderr: "" };
  });
});

test("skips Kotlin setup for iOS, standalone Android logs and filtered Dart tests", () => {
  const run = vi.fn();
  withKotlin(dir, "ios", [routing, logs], run);
  withKotlin(dir, "android", [{ ...logs, file: "e2e/android/logs.e2e.ts" }], run);
  withKotlin(dir, "android", [{ ...routing, name: "Dart" }], run);
  expect(run).toHaveBeenCalledTimes(3);
  expect(spawnSync).not.toHaveBeenCalled();
});

test.each([native, routing, logs])("prepares Kotlin before Vitest for $file", (test) => {
  withKotlin(dir, "android", [test], () => expect(spawnSync).toHaveBeenCalledOnce());
  expect(existsSync(seed)).toBe(false);
});

test("shares one installation across suites and cleans up even when a test fails", () => {
  const cli = (home: string) => ({ home, env: { MOBILEUSE_HOME: home } });
  const installed = cli(join(dir, "installed"));
  const missing = cli(join(dir, "missing"));
  const run = () => {
    copyKotlin(installed);
    externalKotlin(missing);
    const external = join(missing.home, "external");
    expect(missing.env).toMatchObject({ KOTLIN_HOME: external });
    expect(existsSync(join(missing.home, "toolchains"))).toBe(false);
    for (const name of ["compiler", "stdlib"]) {
      expect(readFileSync(join(external, "lib", `kotlin-${name}.jar`), "utf8")).toBe(name);
    }
    throw new Error("test failure");
  };
  expect(() => withKotlin(dir, "android", [routing, logs], run)).toThrow("test failure");
  expect(spawnSync).toHaveBeenCalledOnce();
  expect(existsSync(seed)).toBe(false);
  expect(existsSync(join(installed.home, "toolchains/kotlin/1/lib/kotlin-stdlib-1.jar"))).toBe(
    true,
  );
});

test("removes a partial installation and skips Vitest if setup fails", () => {
  spawnSync.mockImplementationOnce((_, _args, options) => {
    seed = options.env.MOBILEUSE_HOME;
    mkdirSync(seed, { recursive: true });
    return { error: new Error("ETIMEDOUT") };
  });
  const run = vi.fn();
  expect(() => withKotlin(dir, "android", [native], run)).toThrow("ETIMEDOUT");
  expect(run).not.toHaveBeenCalled();
  expect(existsSync(seed)).toBe(false);
});
