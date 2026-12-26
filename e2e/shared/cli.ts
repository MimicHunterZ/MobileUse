import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { resolveMobileUsePaths } from "@mimichunterz/mobileuse-daemon/client";
import { InputParamsSchema, type InputUi } from "@mimichunterz/mobileuse-protocol";
import { checkSnapshot } from "@mimichunterz/mobileuse-snapshot-test";
import { parse } from "yaml";

export const ROOT = resolve(import.meta.dirname, "../..");
export const CLI = join(ROOT, "packages/cli/dist/bin.mjs");
export type MobileUse = ReturnType<typeof createMobileUse>;

export function parseMobileUseJson(stdout: string, args: string[]) {
  const body = JSON.parse(stdout);
  if (!body.ok) return { body };
  if (args[0] === "tree" || args[0] === "find") {
    return { body, snapshot: checkSnapshot(body.data, args) };
  }
  const ui: InputUi | undefined = body.data.ui;
  if (!ui || ui.kind === "unavailable") return { body };
  return { body, snapshot: checkSnapshot(ui, args) };
}

const inputActions = new Set<string>(
  InputParamsSchema.anyOf.map(({ properties }) => properties.action.const),
);

function isInput(args: string[]) {
  return inputActions.has(args[0] ?? "");
}

export function jsonInputArgs(args: string[]) {
  if (!isInput(args) || outputFormat(args) !== undefined) return args;
  return [...args, "--format", "json"];
}

function outputFormat(args: string[]) {
  const index = args.indexOf("--format");
  if (index >= 0) return args[index + 1] ?? "";
  return args.find((arg) => arg.startsWith("--format="))?.slice("--format=".length);
}

type AndroidTarget = { device: string; app: string | readonly string[] };

const targetKeys = [
  "MOBILEUSE_DEVICE",
  "MOBILEUSE_APP",
  "MOBILEUSE_LOCK",
  "MOBILEUSE_LOG_BUFFER",
  "MOBILEUSE_SYSTEM_LOG_BUFFER",
] as const;
type MobileUseEnvironment = { MOBILEUSE_HOME: string } & Partial<
  Record<
    | (typeof targetKeys)[number]
    | "PATH"
    | "TMPDIR"
    | "FLUTTER_ROOT"
    | "MOBILEUSE_FLUTTER_ROOT"
    | "FVM_CACHE_PATH",
    string
  >
>;

function scopeAdb(env: MobileUseEnvironment, home: string, target?: AndroidTarget) {
  const which = spawnSync("which", ["adb"], { encoding: "utf8" });
  if (which.status === 1 && !target) return;
  assert(which.status === 0, "adb is required for Android tests");
  const executable = realpathSync(which.stdout.trim());
  const shim = join(home, "bin");
  mkdirSync(shim);
  const script = join(shim, "adb");
  copyFileSync(join(import.meta.dirname, "scoped-adb.mjs"), script);
  chmodSync(script, 0o755);
  Object.assign(env, {
    PATH: `${shim}:${env.PATH}`,
    MOBILEUSE_E2E_REAL_ADB: executable,
    MOBILEUSE_E2E_SCOPED_DEVICE: target?.device,
    MOBILEUSE_E2E_SCOPED_APP: typeof target?.app === "string" ? target.app : target?.app.join(" "),
  });
}

export function createMobileUse({
  command = [process.execPath, CLI],
  android,
}: {
  command?: string[];
  android?: AndroidTarget;
} = {}) {
  const [executable, ...prefix] = command;
  assert(executable, "Missing mobileuse executable");
  // Keep the daemon's Unix socket path short even when the checkout is deeply nested.
  const home = mkdtempSync("/tmp/mobileuse-e2e-");
  const env: MobileUseEnvironment = { ...process.env, MOBILEUSE_HOME: home };
  for (const key of targetKeys) delete env[key];

  try {
    scopeAdb(env, home, android);
  } catch (error) {
    rmSync(home, { recursive: true, force: true });
    throw error;
  }

  function raw(...args: string[]) {
    const result = spawnSync(executable as string, [...prefix, ...args], {
      env,
      encoding: "utf8",
      maxBuffer: Infinity,
    });
    if (result.error) throw result.error;
    return { code: result.status ?? -1, stdout: result.stdout, stderr: result.stderr };
  }
  function invoke(code: number, args: string[]) {
    const result = raw(...jsonInputArgs(args));
    if (result.code !== code)
      throw new Error(
        `mobileuse ${args.join(" ")} exited ${result.code}, expected ${code}\n${result.stderr}\n${result.stdout}`,
      );
    const format = outputFormat(args);
    if (code === 0 && isInput(args) && format === "text") return result.stdout;
    if (code === 0 && args[0] === "tree" && format !== "json") {
      if (format === "yaml") checkSnapshot(parse(result.stdout), args);
      return result.stdout;
    }
    const { body } = parseMobileUseJson(result.stdout, args);
    assert.equal(body.ok, code === 0, result.stdout);
    return body.ok ? body.data : body.error;
  }

  return Object.assign((...args: string[]) => invoke(0, args), {
    raw,
    home,
    env,
    error: (code: number, ...args: string[]) => invoke(code, args),
    start: (...args: string[]) =>
      spawn(executable, [...prefix, ...jsonInputArgs(args)], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    close() {
      try {
        const { stopping } = invoke(0, ["daemon", "stop"]);
        // The daemon acknowledges stop before cleaning up its forwards and removing its PID file.
        const { pidPath } = resolveMobileUsePaths(home);
        const deadline = performance.now() + 30000;
        const pause = new Int32Array(new SharedArrayBuffer(4));
        while (stopping && existsSync(pidPath)) {
          assert(performance.now() < deadline, `Daemon did not stop: ${pidPath}`);
          Atomics.wait(pause, 0, 0, 20);
        }
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  });
}
