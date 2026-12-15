import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizeAndValidateRecord, parseAndroidPerfLog } from "./android-performance.mjs";

const log = `
capture id=1 total=300 mainWait=8 mainTotal=110 mainInitial=60 mainLongest=60 deferredRounds=1 deferredTasks=2 deferredFetch=160 deferredMainWait=10 deferredMerge=50
breakdown id=1 total=300 mainTotal=110 windowRoots=10 view=40 provider.flutter=50 pages=5 flutterHosts=2 flutterDecode=200 flutterMerge=40 flutterChannel.2=140 flutterChannel.3=170 maxLocalId=8
encode id=1 duration=40 frameBytes=4096 maxRSS=1024000
rpc id=1 status=ok decode=10 write=15 total=400
`;

function validate(text) {
  return normalizeAndValidateRecord("1", parseAndroidPerfLog(text)["1"], 7);
}

test("keeps per-host round trips separate from overlapping decode and batch time", () => {
  const sample = validate(log);
  assert.equal(sample.mainLongestNs, 60);
  assert.equal(sample.breakdown.maxLocalId, 8);
  assert.deepEqual(sample.breakdown.flutterChannelNs, { 2: 140, 3: 170 });
  assert.equal(sample.breakdown.composeHosts, 0);
});

test("rejects missing or malformed required measurements", () => {
  for (const field of ["duration=40", "decode=10", "write=15", "mainWait=8", "maxLocalId=8"]) {
    assert.throws(() => validate(log.replace(field, "")), new RegExp(field.split("=")[0]));
  }
  assert.throws(() => validate(log.replace("write=15", "write=15ms")), /write/);
  assert.throws(() => validate(log.replace("flutterChannel.3=170", "")), /flutterChannel/);
});
