import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function runDirectory() {
  const directory = process.env.MUSE_E2E_RUN_DIR;
  assert(directory, "Run device tests with pnpm e2e or pnpm review");
  return directory;
}

export function selectedDevice() {
  const device = process.env.MUSE_E2E_DEVICE;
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
