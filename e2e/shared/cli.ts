import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { checkSnapshot } from "@mimichunterz/mobileuse-snapshot-test";
import { parse } from "yaml";

export const ROOT = resolve(import.meta.dirname, "../..");
export const CLI = join(ROOT, "packages/cli/dist/bin.mjs");
export type Muse = ReturnType<typeof createMuse>;

function treeFormat(args: string[]) {
  const index = args.indexOf("--format");
  if (index >= 0) return args[index + 1];
  return args.find((arg) => arg.startsWith("--format="))?.slice("--format=".length);
}

export function createMuse(command = [process.execPath, CLI]) {
  const [executable, ...prefix] = command;
  assert(executable, "Missing muse executable");
  // Keep the daemon's Unix socket path short even when the checkout is deeply nested.
  const home = mkdtempSync("/tmp/muse-e2e-");
  const env: NodeJS.ProcessEnv = { ...process.env, MUSE_HOME: home };
  for (const key of ["MUSE_DEVICE", "MUSE_APP", "MUSE_LOCK"]) delete env[key];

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
    const result = raw(...args);
    if (result.code !== code)
      throw new Error(
        `muse ${args.join(" ")} exited ${result.code}, expected ${code}\n${result.stderr}\n${result.stdout}`,
      );
    if (code === 0 && args[0] === "tree" && treeFormat(args) !== "json") {
      if (treeFormat(args) === "yaml") checkSnapshot(parse(result.stdout), args);
      return result.stdout;
    }
    const body = JSON.parse(result.stdout);
    assert.equal(body.ok, code === 0, result.stdout);
    if (!body.ok) return body.error;
    if (args[0] === "tree" || args[0] === "find") checkSnapshot(body.data, args);
    return body.data;
  }

  return Object.assign((...args: string[]) => invoke(0, args), {
    raw,
    home,
    env,
    error: (code: number, ...args: string[]) => invoke(code, args),
    start: (...args: string[]) =>
      spawn(executable, [...prefix, ...args], {
        env,
        stdio: ["ignore", "pipe", "pipe"],
      }),
    close() {
      try {
        invoke(0, ["daemon", "stop"]);
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    },
  });
}
