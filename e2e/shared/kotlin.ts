import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { CLI, type MobileUse } from "./cli.ts";
import { runDirectory } from "./run.ts";
import { measure } from "./timing.ts";

export const flutterNativeEval =
  "enforces native vs Flutter routing, cross-platform file suffixes, and disambiguates multiple Flutter engines";

const seed = (dir = runDirectory()) => join(dir, ".setup", "android");
type CliHome = Pick<MobileUse, "home" | "env">;

function setup(env: NodeJS.ProcessEnv, timeout: number) {
  const { error, status, stdout, stderr } = spawnSync(process.execPath, [CLI, "setup", "android"], {
    env,
    timeout,
    encoding: "utf8",
  });
  if (error) throw error;
  assert.equal(status, 0, stdout + stderr);
  return JSON.parse(stdout).data;
}

// Use the collected tests so filtering Flutter eval down to Dart stays offline.
export function withKotlin<T>(
  dir: string,
  platform: "android" | "ios",
  tests: { file: string; name: string }[],
  run: () => T,
) {
  const needed = tests.some(
    ({ file, name }) =>
      file === "e2e/android/eval.e2e.ts" ||
      file === "e2e/flutter/logs.e2e.ts" ||
      (file === "e2e/flutter/eval.e2e.ts" && name === flutterNativeEval),
  );
  if (platform !== "android" || !needed) return run();
  const home = seed(dir);
  try {
    measure(dir, "setup android", () => {
      const installed = setup({ ...process.env, MOBILEUSE_HOME: home }, 30 * 60_000);
      writeFileSync(join(home, "setup.json"), JSON.stringify(installed));
    });
    return run();
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

export function copyKotlin(cli: CliHome) {
  cpSync(join(seed(), "toolchains"), join(cli.home, "toolchains"), { recursive: true });
}

// Supply the unversioned names recognized by the old daemon before its first command.
export function externalKotlin(cli: CliHome) {
  const { path, compilerVersion, android } = JSON.parse(
    readFileSync(join(seed(), "setup.json"), "utf8"),
  );
  const external = join(cli.home, "external");
  const lib = join(external, "lib");
  cpSync(join(path, "lib"), lib, { recursive: true });
  cpSync(join(path, "snippet"), lib, { recursive: true });
  renameSync(
    join(lib, `kotlin-compiler-embeddable-${compilerVersion}.jar`),
    join(lib, "kotlin-compiler.jar"),
  );
  renameSync(join(lib, `kotlin-stdlib-${compilerVersion}.jar`), join(lib, "kotlin-stdlib.jar"));
  Object.assign(cli.env, { KOTLIN_HOME: external, ANDROID_HOME: resolve(android, "../../..") });
}

export function setupOffline(cli: CliHome) {
  // Isolate Maven and Gradle only for setup. Keep adb's HOME intact in the daemon.
  return setup(
    {
      ...cli.env,
      HOME: cli.home,
      GRADLE_USER_HOME: join(cli.home, ".gradle"),
      NODE_OPTIONS: "--import=data:text/javascript,globalThis.fetch=undefined",
    },
    60_000,
  );
}
