import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Gate } from "./ci-changes.ts";
import { type Evidence, saveEvidence, verifyJob } from "./ci-evidence.ts";

const { CI_GATE, CI_JOB, CI_IOS_BRIDGE, GITHUB_SHA, MOBILEUSE_E2E_DEVICE: device } = process.env;
assert(CI_GATE && CI_JOB && GITHUB_SHA, "Missing CI plan, job or revision");
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
assert.equal(revision, GITHUB_SHA, "CI is testing a different checkout");
const gate: Gate = JSON.parse(CI_GATE);
const job = gate.jobs.find((row) => row.id === CI_JOB);

if (!job) {
  const version = gate.versions.find((v) => CI_JOB === `flutter-${v}`);
  assert(version, `Unknown CI job: ${CI_JOB}`);
  const installed = JSON.parse(
    execFileSync("flutter", ["--version", "--machine"], { encoding: "utf8" }),
  );
  assert.equal(installed.frameworkVersion, version);
  saveEvidence({
    id: CI_JOB,
    runtime: version,
    revision,
    runs: [],
    instrumentation: false,
  });
} else {
  const directory = mkdtempSync(join(tmpdir(), "mobileuse-ci-"));
  const { id, runtime, instrumentation } = job;
  if (runtime !== "offline") assert(device, "A device is required by the plan");
  if (runtime === "api-35") {
    assert(device);
    const sdk = execFileSync("adb", ["-s", device, "shell", "getprop", "ro.build.version.sdk"], {
      encoding: "utf8",
    }).trim();
    assert.equal(sdk, "35", "Unexpected emulator API");
  }
  if (instrumentation) {
    execFileSync(
      "sdk/android/gradlew",
      [
        "-p",
        "sdk/android",
        ":demo-app:connectedDebugAndroidTest",
        ":mobileuse-sdk:connectedDebugAndroidTest",
      ],
      { stdio: "inherit" },
    );
    execFileSync("python3", ["-B", "scripts/ci-instrumentation.py"], { stdio: "inherit" });
  }
  const compiled: Pick<Evidence, "swiftSnippet" | "dartSnippet"> = {};
  for (const language of ["swift", "dart"] as const) {
    const step = `${language}Snippet` as const;
    if (gate[step] !== id) continue;
    execFileSync(
      process.execPath,
      ["packages/mobileuse-daemon/src/eval/check-snippets.ts", language],
      {
        stdio: "inherit",
      },
    );
    compiled[step] = true;
  }
  const runs = [];
  for (const [index, batch] of job.batches.entries()) {
    const plan = join(directory, `batch-${index}.json`);
    const receipt = join(directory, `result-${index}.json`);
    writeFileSync(plan, JSON.stringify(batch));
    const args = ["e2e", batch.app, "--plan", plan];
    if (batch.app === "flutter") args.push("--platform", batch.platform);
    execFileSync("pnpm", args, {
      stdio: "inherit",
      env: {
        ...process.env,
        MOBILEUSE_E2E_RECEIPT: receipt,
        MOBILEUSE_E2E_IOS_RUNTIME: batch.platform === "ios" ? runtime : undefined,
      },
    });
    runs.push(JSON.parse(readFileSync(receipt, "utf8")));
  }
  const evidence: Evidence = {
    id,
    ...compiled,
    revision,
    runtime,
    ...(CI_IOS_BRIDGE === "success" && { iosBridge: true }),
    ...(device && { device }),
    runs,
    instrumentation,
  };
  verifyJob(job, evidence);
  saveEvidence(evidence);
}
