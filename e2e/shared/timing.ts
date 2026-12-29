import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";

export function readTimings(directory: string): unknown[] {
  return readFileSync(join(directory, "timings.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

// Workers are isolated, with fileParallelism disabled. Append as phases finish so a later
// failure cannot discard earlier measurements. Nested phases are not additive.
export function startPhase(directory: string, name: string) {
  const started = Date.now();
  const start = performance.now();
  return (ok: boolean, detail?: string) => {
    const ms = Math.round(performance.now() - start);
    const phase = { name, started, ms, ok, detail };
    appendFileSync(join(directory, "timings.jsonl"), `${JSON.stringify(phase)}\n`);
    console.log(`[e2e] ${name}: ${ms} ms${ok ? "" : " failed"}${detail ? ` (${detail})` : ""}`);
  };
}

export function measure<T>(directory: string, name: string, run: () => T): T {
  const finish = startPhase(directory, name);
  let ok = false;
  try {
    const result = run();
    ok = true;
    return result;
  } finally {
    finish(ok);
  }
}
