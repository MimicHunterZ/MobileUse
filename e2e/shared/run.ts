import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The launcher sets every key, but an isolated worker may start without it.
export type RunEnvironment = Record<
  | "MUSE_E2E_DEVICE"
  | "MUSE_E2E_SECOND_DEVICE"
  | "MUSE_E2E_ANDROID_DEVICE"
  | "MUSE_E2E_PLATFORM"
  | "MUSE_E2E_CASE"
  | "MUSE_E2E_RUN_DIR"
  | "MUSE_E2E_REVIEW",
  string | undefined
>;
export const runEnv: Readonly<Partial<RunEnvironment>> = process.env;

export function runDirectory() {
  const directory = runEnv.MUSE_E2E_RUN_DIR;
  assert(directory, "Run device tests with pnpm e2e or pnpm review");
  return directory;
}

export function selectedDevice() {
  const device = runEnv.MUSE_E2E_DEVICE;
  assert(device, "Select a device with --device");
  return device;
}

// Vitest isolates each suite in its own worker. The runner schedules them serially.
export function oncePerRun(key: string, prepare: () => void) {
  const directory = join(runDirectory(), ".setup");
  const marker = join(directory, key);
  if (existsSync(marker)) return;
  mkdirSync(directory, { recursive: true });
  prepare();
  writeFileSync(marker, "");
}
