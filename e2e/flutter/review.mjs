import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeReview } from "../review.mjs";

import { flutterCases } from "./review-cases.mjs";

const dir = import.meta.dirname;
const report = join(dir, "build/review.json");
const output = join(dir, "../mobileuse-flutter-demo-review.html");

execFileSync("pnpm", ["e2e:android", "-t", "Flutter"], {
  cwd: join(dir, "../.."),
  env: { ...process.env, MUSE_E2E_FLUTTER: "1", MUSE_FLUTTER_REPORT: report },
  stdio: "inherit",
});

const { device, api, samples } = JSON.parse(readFileSync(report, "utf8"));
const cases = flutterCases(samples, "android");
await writeReview(output, { title: "Flutter UI 快照验收", device, api, cases, verified: true });
