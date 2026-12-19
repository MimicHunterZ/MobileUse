import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import type { RawNode } from "@mimichunterz/mobileuse-protocol";
import type { Muse } from "../shared/cli.ts";
import { selectedDevice } from "../shared/run.ts";

export const device = selectedDevice();
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function adb(serial: string, ...args: string[]): string {
  return execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" });
}

export function flatten(roots: RawNode[]): RawNode[] {
  return roots.flatMap((node) => [node, ...flatten(node.children ?? [])]);
}

export function requireNode(node: RawNode | undefined, description: string): RawNode {
  if (!node) throw new Error(`Missing node: ${description}`);
  return node;
}

export async function startActivity(cli: Muse, app: string, activity: string, ...extras: string[]) {
  adb(
    device,
    "shell",
    "am",
    "start",
    "-W",
    "--activity-clear-task",
    "-n",
    `${app}/${activity}`,
    ...extras,
  );
  for (let i = 0; i < 30; i++) {
    const result = cli.raw("apps", "-d", device);
    const apps = result.stdout ? JSON.parse(result.stdout) : undefined;
    if (
      apps?.ok &&
      apps.data.apps.some(
        (a: { appId: string; foreground: boolean }) => a.appId === app && a.foreground,
      )
    )
      return;
    await sleep(500);
  }
  throw new Error(`${app} did not connect`);
}

export function scopeAdbToApp(cli: Muse, app: string): void {
  const executable = realpathSync(execFileSync("which", ["adb"], { encoding: "utf8" }).trim());
  const shim = join(cli.home, "bin");
  const ports = join(cli.home, "adb-ports");
  mkdirSync(shim);
  mkdirSync(ports);
  const script = join(shim, "adb");
  copyFileSync(join(import.meta.dirname, "scoped-adb.mjs"), script);
  chmodSync(script, 0o755);
  Object.assign(cli.env, {
    PATH: `${shim}:${cli.env.PATH}`,
    MUSE_E2E_REAL_ADB: executable,
    MUSE_E2E_SCOPED_DEVICE: device,
    MUSE_E2E_SCOPED_APP: app,
    MUSE_E2E_SCOPED_PORTS: ports,
  });
}

export function forwardList(): string[] {
  return execFileSync("adb", ["forward", "--list"], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
