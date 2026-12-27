import { expect, test } from "vitest";
import { macTimings } from "./ci-timing.ts";

const time = (seconds: number) => new Date(seconds * 1000).toISOString();
const job = (name: string, ready: number, start: number, end: number) => ({
  name,
  labels: ["macos-15"],
  conclusion: "success",
  created_at: time(ready),
  started_at: time(start),
  completed_at: time(end),
});

test("measures runner queue only after job creation and all dependencies", () => {
  const jobs = [
    { ...job("Select checks", 0, 4, 17), labels: ["ubuntu-latest"] },
    job("Darwin backends and CLI package", 0, 119, 180),
    job("Installed CLI / ios-18-5-input", 17, 483, 1158),
    job("Installed CLI / ios-26-0-input", 180, 183, 1059),
    { ...job("Simulator / flutter-ios-26-0", 17, 19, 692), conclusion: "failure" },
  ];
  expect(macTimings(time(0), jobs)).toEqual([
    { name: jobs[2]?.name, before: 180, queue: 303, execution: 675, elapsed: 1158 },
    { name: jobs[3]?.name, before: 180, queue: 3, execution: 876, elapsed: 1059 },
    { name: jobs[4]?.name, before: 17, queue: 2, execution: 673, elapsed: 692 },
    { name: jobs[1]?.name, before: 17, queue: 102, execution: 61, elapsed: 180 },
  ]);
});

test("a partial rerun counts only jobs executed in this attempt", () => {
  const jobs = [
    job("reused", 102, 3, 85),
    { ...job("ignored", 104, 109, 120), conclusion: "skipped" },
    { ...job("pending", 104, 106, 125), completed_at: null },
    job("rerun", 102, 110, 171),
  ];
  expect(macTimings(time(100), jobs)).toEqual([
    { name: "rerun", before: 2, queue: 8, execution: 61, elapsed: 71 },
  ]);
});
