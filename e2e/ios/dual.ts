import assert from "node:assert/strict";
import { once } from "node:events";
import { text } from "node:stream/consumers";
import { type Muse, parseMuseJson } from "../shared/cli.ts";
import { runEnv } from "../shared/run.ts";
import { device, sim } from "./host.ts";
export function pair(): [string, string] {
  const second = runEnv.MUSE_E2E_SECOND_DEVICE;
  assert(second && device && device !== second, "Two different iOS simulators required");
  return [device, second];
}
export async function concurrent(muse: Muse, ...args: string[]) {
  const proc = muse.start(...args);
  const [[code], stdout, stderr] = await Promise.all([
    once(proc, "close"),
    text(proc.stdout),
    text(proc.stderr),
  ]);
  assert.equal(code, 0, stderr + stdout);
  const { body } = parseMuseJson(stdout, args);
  assert(body.ok);
  return body.data;
}

export function closeApps(muse: Muse, apps: Iterable<[string, string]>) {
  const failures: unknown[] = [];
  try {
    for (const [id, bundle] of apps) {
      try {
        sim("terminate", id, bundle);
      } catch (error) {
        failures.push(error);
      }
    }
  } finally {
    muse.close();
  }
  if (failures.length) throw new AggregateError(failures, "Failed to close simulator apps");
}
