import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  checkSelection,
  type Registration,
  testKeys,
  verifyIOSVersion,
} from "../e2e/shared/selection.ts";
import type { Gate } from "./ci-changes.ts";
import type { DeviceJob } from "./ci-matrix.ts";

export interface Receipt {
  app: string;
  platform: string;
  device?: string;
  iosVersion?: string;
  expected: Registration[];
  passed: Registration[];
}
export interface Evidence {
  id: string;
  revision: string;
  runtime: string;
  device?: string;
  runs: Receipt[];
  instrumentation: boolean;
  iosBridge?: boolean;
}
export function saveEvidence(evidence: Evidence) {
  const directory = "artifacts/ci";
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, `${evidence.id}.json`), JSON.stringify(evidence), { flag: "wx" });
}

export function loadEvidence(directory: string): Evidence[] {
  return readdirSync(directory).map((name) => {
    const dir = join(directory, name);
    const [file, ...extra] = readdirSync(dir);
    assert(
      file && !extra.length && name === `ci-proof-${file.slice(0, -5)}` && file.endsWith(".json"),
      `Unexpected result: ${name}`,
    );
    const evidence: Evidence = JSON.parse(readFileSync(join(dir, file), "utf8"));
    assert.equal(file, `${evidence.id}.json`);
    return evidence;
  });
}

export function verifyJob(job: DeviceJob, evidence: Evidence) {
  assert.equal(evidence.id, job.id);
  assert.equal(evidence.runtime, job.runtime, job.id);
  assert.equal(evidence.instrumentation, job.instrumentation, job.id);
  if (job.runtime === "offline") assert.equal(evidence.device, undefined);
  else assert(evidence.device, `Missing device for ${job.id}`);
  assert.equal(evidence.runs.length, job.batches.length, job.id);
  for (const [i, batch] of job.batches.entries()) {
    const run = evidence.runs[i];
    assert(
      run &&
        run.app === batch.app &&
        run.platform === batch.platform &&
        run.device === evidence.device,
      `Wrong host for ${job.id}`,
    );
    if (batch.platform === "ios") {
      verifyIOSVersion(job.runtime, run.iosVersion);
      assert.equal(
        run.iosVersion,
        evidence.runs[0]?.iosVersion,
        `iOS version changed in ${job.id}`,
      );
    } else assert.equal(run.iosVersion, undefined, job.id);
    const files = batch.suites.map((name) => `e2e/${batch.app}/${name}.e2e.ts`);
    checkSelection(run.expected, files, batch.only);
    assert.deepEqual(testKeys(run.expected), testKeys(run.passed), `Incomplete run: ${job.id}`);
  }
}

export function verifyCI(
  gate: Gate,
  needs: Record<
    string,
    {
      result: string;
      outputs?: {
        bridge?: string;
        snapshotReplay?: string;
        oslogReplay?: string;
        swiftSnippet?: string;
        dartSnippet?: string;
      };
    }
  >,
  evidence: Evidence[],
  revision: string,
) {
  assert.equal(gate.unmapped, 0, "Missing E2E registration or migration. See Select checks.");
  assert.deepEqual(
    Object.keys(needs).sort(),
    Object.keys(gate.required).sort(),
    "CI job set changed",
  );
  for (const [job, required] of Object.entries(gate.required)) {
    assert.equal(
      needs[job]?.result,
      required ? "success" : "skipped",
      `Unexpected job result: ${job}`,
    );
  }
  if (gate.snapshotReplay) {
    assert.equal(
      needs["mac-host"]?.outputs?.snapshotReplay,
      "success",
      "Missing iOS snapshot replay",
    );
  }
  if (gate.oslogReplay) {
    assert.equal(needs["mac-host"]?.outputs?.oslogReplay, "success", "Missing iOS log replay");
  }
  for (const step of ["swiftSnippet", "dartSnippet"] as const) {
    if (gate[step])
      assert.equal(needs["mac-host"]?.outputs?.[step], "success", `Missing ${step} compilation`);
  }
  const bridgeOwners = evidence.filter((item) => item.iosBridge === true).map((item) => item.id);
  const { ios } = needs;
  if (ios?.outputs?.bridge === "success") bridgeOwners.push("ios");
  assert.deepEqual(
    bridgeOwners,
    gate.iosBridge ? [gate.iosBridge] : [],
    "Missing, duplicate or misplaced Swift bridge compilation",
  );
  const expected = [
    ...gate.jobs.map((job) => job.id),
    ...gate.versions.map((version) => `flutter-${version}`),
  ];
  assert.deepEqual(
    evidence.map((e) => e.id).sort(),
    expected.sort(),
    "Missing or duplicate matrix result",
  );
  for (const item of evidence) {
    assert.equal(item.revision, revision, `Wrong commit: ${item.id}`);
    const job = gate.jobs.find((job) => job.id === item.id);
    if (job) verifyJob(job, item);
    else {
      assert.equal(item.id, `flutter-${item.runtime}`);
      assert.equal(item.runs.length, 0);
      assert.equal(item.instrumentation, false);
      assert.equal(item.device, undefined);
    }
  }
}

if (import.meta.main) {
  const { CI_NEEDS, CI_GATE, GITHUB_SHA } = process.env;
  assert(CI_NEEDS && CI_GATE && GITHUB_SHA, "Missing CI inputs");
  const gate: Gate = JSON.parse(CI_GATE);
  const receipts = gate.jobs.length || gate.versions.length ? loadEvidence("artifacts/proofs") : [];
  verifyCI(gate, JSON.parse(CI_NEEDS), receipts, GITHUB_SHA);
  console.log(`Verified ${receipts.length} matrix results for ${GITHUB_SHA}`);
}
