import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepareHosts } from "../e2e/ios/build.ts";
import { iosBatchSetup, oncePerRun } from "../e2e/shared/run.ts";
import type { Gate } from "./ci-changes.ts";
import { type Evidence, saveEvidence, verifyJob } from "./ci-evidence.ts";

const {
  CI_GATE,
  CI_JOB,
  CI_IOS_BRIDGE,
  GITHUB_SHA,
  MOBILEUSE_E2E_DEVICE: device,
  MOBILEUSE_E2E_IOS_SETUP: setup,
} = process.env;
assert(CI_GATE && CI_JOB && GITHUB_SHA, "Missing CI plan, job or revision");
const revision = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
assert.equal(revision, GITHUB_SHA, "CI is testing a different checkout");
const gate: Gate = JSON.parse(CI_GATE);
const job = gate.jobs.find((row) => row.id === CI_JOB);

if (process.argv[2] === "--prepare-ios") {
  assert(job && setup && job.batches.every((batch) => batch.platform === "ios"));
  if (job.batches.some((batch) => batch.app === "flutter")) {
    oncePerRun(
      "flutter-built",
      () => {
        execFileSync("bash", ["demos/flutter/build-ios.sh"], { stdio: "inherit" });
      },
      setup,
    );
  } else {
    const first = job.batches[0];
    assert(first);
    prepareHosts(new Set(first.suites));
  }
} else if (!job) {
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
        MOBILEUSE_E2E_IOS_SETUP:
          batch.app === "ios" ? iosBatchSetup(setup, index, batch.suites) : setup,
        // The marker is created only after this runner finishes building the app.
        MOBILEUSE_SKIP_FLUTTER_IOS_BUILD:
          batch.app === "flutter" &&
          batch.platform === "ios" &&
          ((setup && existsSync(join(setup, "flutter-built"))) ||
            job.batches[index - 1]?.app === "flutter")
            ? "1"
            : undefined,
      },
    });
    runs.push(JSON.parse(readFileSync(receipt, "utf8")));
  }
  const evidence: Evidence = {
    id,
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
