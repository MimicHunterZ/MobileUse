import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

const dir = import.meta.dirname;
const report = join(dir, "build/review.json");
const output = join(dir, "../mobileuse-flutter-demo-review.html");

execFileSync("pnpm", ["e2e:android", "-t", "Flutter"], {
  cwd: join(dir, "../.."),
  env: { ...process.env, MUSE_E2E_FLUTTER: "1", MUSE_FLUTTER_REPORT: report },
  stdio: "inherit",
});

const data = JSON.parse(readFileSync(report, "utf8"));
for (const { yaml, full, png } of Object.values(data.samples)) {
  assert.equal(parse(yaml).snapshotId, full.snapshotId);
  const image = Buffer.from(png, "base64");
  assert.equal(image.readUInt32BE(16), full.screen.width);
  assert.equal(image.readUInt32BE(20), full.screen.height);
}
const template = readFileSync(join(dir, "review.template.html"), "utf8");
const payload = JSON.stringify(data).replaceAll("<", "\\u003c");
writeFileSync(
  output,
  template.replace('"__SAMPLES__"', () => payload),
);
console.log(output);
