import { execFileSync } from "node:child_process";
import type { MobileUse } from "../shared/cli.ts";
import { selectedDevice } from "../shared/run.ts";

export const device = selectedDevice();
export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function adb(serial: string, ...args: string[]): string {
  return execFileSync("adb", ["-s", serial, ...args], { encoding: "utf8" });
}

export { flatten, requireNode } from "../shared/nodes.ts";

export async function startActivity(
  cli: MobileUse,
  app: string,
  activity: string,
  ...extras: string[]
) {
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

export function forwardList(): string[] {
  return execFileSync("adb", ["forward", "--list"], { encoding: "utf8" })
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}
