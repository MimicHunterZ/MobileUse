import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { measure, startPhase } from "./timing.ts";

// The launcher sets every key, but an isolated worker may start without it.
export type RunEnvironment = Record<
  | "MOBILEUSE_E2E_DEVICE"
  | "MOBILEUSE_E2E_SECOND_DEVICE"
  | "MOBILEUSE_E2E_ANDROID_DEVICE"
  | "MOBILEUSE_E2E_PLATFORM"
  | "MOBILEUSE_E2E_CASE"
  | "MOBILEUSE_E2E_RUN_DIR"
  | "MOBILEUSE_E2E_REVIEW",
  string | undefined
>;
export const runEnv: Readonly<Partial<RunEnvironment>> = process.env;

export function runDirectory() {
  const directory = runEnv.MOBILEUSE_E2E_RUN_DIR;
  assert(directory, "Run device tests with pnpm e2e or pnpm review");
  return directory;
}

export function selectedDevice() {
  const device = runEnv.MOBILEUSE_E2E_DEVICE;
  assert(device, "Select a device with --device");
  return device;
}

// Another host can overwrite the Swift object files LLDB needs for Eval.
// The standalone reboot batch only reuses Geometry on the same simulator.
export function iosBatchSetup(setup: string | undefined, index: number, suites: string[]) {
  return index === 0 || (suites.length === 1 && suites[0] === "reconnect") ? setup : undefined;
}

// Vitest isolates each suite in its own worker. The runner schedules them serially.
export function oncePerRun(key: string, prepare: () => void, jobDirectory?: string) {
  const run = runDirectory();
  const directory = join(run, ".setup");
  const marker = join(directory, key);
  if (existsSync(marker)) return;
  mkdirSync(directory, { recursive: true });
  const shared = jobDirectory && join(jobDirectory, key);
  if (shared && existsSync(shared)) {
    startPhase(run, key)(true, "reused");
  } else {
    measure(run, key, prepare);
    if (shared) writeFileSync(shared, "", { flag: "wx" });
  }
  writeFileSync(marker, "");
}
