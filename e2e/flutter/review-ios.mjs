import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeReview } from "../review.mjs";

import { verifyPixels } from "./pixels.mjs";
import { flutterCases } from "./review-cases.mjs";

const dir = import.meta.dirname;

const reportArg = process.argv[2];
let reportPath = reportArg;
if (!reportPath) {
  const simulator = process.env.MUSE_IOS_SIMULATOR;
  assert(simulator, "Set MUSE_IOS_SIMULATOR or pass an existing report JSON path");
  reportPath = join(dir, `build/review-ios-${simulator}.json`);
  execFileSync("python3", ["-B", join(dir, "ios.py")], {
    cwd: join(dir, "../.."),
    env: { ...process.env, MUSE_FLUTTER_IOS_REPORT: reportPath },
    stdio: "inherit",
  });
}

const { device, os, osVersion, environment, samples } = JSON.parse(
  readFileSync(reportPath, "utf8"),
);
if (reportArg) {
  for (const key of ["hybrid", "dual", "rebuilt"]) {
    const sample = samples[key];
    sample.measurements = verifyPixels(key, sample.full, Buffer.from(sample.png, "base64"), "ios");
  }
}
const cases = flutterCases(samples, "ios");

const output = join(dir, `../mobileuse-flutter-ios-${osVersion}-review.html`);
await writeReview(output, {
  title: `Flutter UI 快照验收（${os}）`,
  device,
  os,
  environment,
  cases,
  verified: true,
});
