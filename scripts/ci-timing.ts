import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

interface Job {
  name: string;
  labels: string[];
  conclusion: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

export function macTimings(attempt: string, jobs: Job[]) {
  const start = Date.parse(attempt);
  assert(Number.isFinite(start), "Missing attempt start time");
  function completed(name: string) {
    const time = jobs.find((job) => job.name === name)?.completed_at;
    return time ? Date.parse(time) : start;
  }
  const selection = completed("Select checks");
  const packageReady = completed("Darwin backends and CLI package");
  return jobs
    .flatMap((job) => {
      if (!job.labels.some((label) => /^macos-/i.test(label))) return [];
      if (!job.started_at || !job.completed_at || job.conclusion === "skipped") return [];
      // GitHub includes reused results in a partial rerun. Those jobs began
      // before the current attempt and did not queue for another runner.
      const began = Date.parse(job.started_at);
      const end = Date.parse(job.completed_at);
      const ready = Math.max(
        start,
        selection,
        Date.parse(job.created_at),
        job.name.startsWith("Installed CLI / ") ? packageReady : start,
      );
      if (!(began >= ready && end >= began)) return [];
      return [
        {
          name: job.name,
          before: (ready - start) / 1000,
          queue: (began - ready) / 1000,
          execution: (end - began) / 1000,
          elapsed: (end - start) / 1000,
        },
      ];
    })
    .sort((a, b) => b.elapsed - a.elapsed);
}

if (import.meta.main) {
  const [attempt, file] = process.argv.slice(2);
  assert(attempt && file);
  const rows = macTimings(attempt, JSON.parse(readFileSync(file, "utf8")));
  if (rows.length) {
    console.log("#### Mac runners · current attempt\n");
    console.log("| Job | Before ready (s) | Queue (s) | Execution (s) | Finished at (s) |");
    console.log("|---|---:|---:|---:|---:|");
    for (const { name, before, queue, execution, elapsed } of rows) {
      const label = name.replace(/[^A-Za-z0-9 /.()-]/g, "?");
      console.log(`| ${label} | ${before} | ${queue} | ${execution} | ${elapsed} |`);
    }
    const total = rows.reduce((sum, row) => sum + row.execution, 0);
    console.log(
      `\n${total} s of Mac execution across ${rows.length} jobs. Times are relative to the attempt start. Queue includes scheduling after dependencies finish.\n`,
    );
  }
}
