#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(import.meta.dirname, "..");
const CLI = resolve(ROOT, "packages/cli/dist/bin.mjs");
const PERF_TAG = "MobileUsePerf";
const PERF_PROP = "debug.mobileuse.perf";
const PERF_LOG_TIMEOUT_MS = 2_000;
const EXEC_MAX_BUFFER = 64 * 1024 * 1024;

const SUMMARY_METRIC_SELECTORS = [
  ["mainTotal", (s) => s.mainTotalNs],
  ["mainLongest", (s) => s.mainLongestNs],
  ["captureTotal", (s) => s.captureTotalNs],
  ["view", (s) => s.breakdown.viewNs],
  ["compose", (s) => s.breakdown.providers.compose ?? 0],
  ["flutter", (s) => s.breakdown.providers.flutter ?? 0],
  ["encode", (s) => s.encodeNs],
  ["rpcTotal", (s) => s.rpcTotalNs],
  ["cli", (s) => s.cliNs],
];

function cleanMobileUseEnv() {
  const env = { ...process.env };
  delete env.MOBILEUSE_DEVICE;
  delete env.MOBILEUSE_APP;
  delete env.MOBILEUSE_LOCK;
  return env;
}

function adb(device, ...args) {
  return execFileSync("adb", ["-s", device, ...args], {
    encoding: "utf8",
    maxBuffer: EXEC_MAX_BUFFER,
  });
}

function readPerfLog(device, since) {
  return adb(device, "logcat", "-d", "-T", since, "-v", "raw", "-s", `${PERF_TAG}:I`);
}

export function unwrapCliResponse(stdout) {
  const body = JSON.parse(stdout);
  assert.equal(body.ok, true, `CLI returned error: ${stdout}`);
  return body.data;
}

function mobileuse(...args) {
  const out = execFileSync(process.execPath, [CLI, ...args], {
    encoding: "utf8",
    cwd: ROOT,
    env: cleanMobileUseEnv(),
    maxBuffer: EXEC_MAX_BUFFER,
  });
  return unwrapCliResponse(out);
}

function pickDevice(explicit) {
  if (explicit) return explicit;
  if (process.env.MOBILEUSE_E2E_DEVICE) return process.env.MOBILEUSE_E2E_DEVICE;
  const online = execFileSync("adb", ["devices"], { encoding: "utf8" })
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((parts) => parts[1] === "device")
    .map((parts) => parts[0]);
  if (online.length !== 1) {
    throw new Error(`Expected 1 online Android device, found ${online.length}. Pass --device.`);
  }
  return online[0];
}

export function walkCount(tree) {
  if (!tree) return 0;
  if (Array.isArray(tree)) {
    let total = 0;
    for (const root of tree) total += walkCount(root);
    return total;
  }
  let total = 1;
  if (Array.isArray(tree.children)) {
    for (const child of tree.children) total += walkCount(child);
  }
  return total;
}

export function snapshotRequestId(snapshotPath) {
  const match = /^tree-\d+-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.json$/.exec(
    basename(snapshotPath),
  );
  assert.ok(match, `Missing request UUID in snapshot path: ${snapshotPath}`);
  return match[1];
}

export function parseAndroidPerfLog(text, requestId) {
  const records = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split(/\s+/);
    const kind = parts[0];
    if (kind !== "capture" && kind !== "breakdown" && kind !== "encode" && kind !== "rpc") {
      continue;
    }
    const fields = {};
    for (const token of parts.slice(1)) {
      const idx = token.indexOf("=");
      if (idx <= 0) continue;
      fields[token.slice(0, idx)] = token.slice(idx + 1);
    }
    const reqId = fields.id;
    if (!reqId || (requestId !== undefined && requestId !== reqId)) continue;
    delete fields.id;
    records[reqId] ??= {};
    assert.equal(records[reqId][kind], undefined, `Duplicate ${kind} for ${reqId}: ${line}`);
    records[reqId][kind] = fields;
  }
  return records;
}

function toInt(obj, key) {
  const raw = obj[key];
  assert.match(raw ?? "", /^\d+$/, `Expected nonnegative integer for ${key}, got ${raw}`);
  const value = Number(raw);
  assert.ok(Number.isSafeInteger(value), `Out of range for ${key}: ${raw}`);
  return value;
}

function optionalInt(obj, key) {
  return obj[key] === undefined ? 0 : toInt(obj, key);
}

export function normalizeAndValidateRecord(reqId, entry, snapshotNodeCount) {
  assert.deepEqual(
    Object.keys(entry).sort(),
    ["breakdown", "capture", "encode", "rpc"],
    `Incomplete perf record for ${reqId}: ${JSON.stringify(entry)}`,
  );
  const { capture, breakdown: rawBreakdown, encode, rpc } = entry;
  assert.equal(rpc.status, "ok", `Expected ok rpc status for ${reqId}`);

  const totalNs = toInt(capture, "total");
  const mainWaitNs = toInt(capture, "mainWait");
  const mainTotalNs = toInt(capture, "mainTotal");
  const mainInitialNs = toInt(capture, "mainInitial");
  const mainLongestNs = toInt(capture, "mainLongest");
  const deferredRounds = toInt(capture, "deferredRounds");
  const deferredTasks = toInt(capture, "deferredTasks");
  const deferredFetchNs = toInt(capture, "deferredFetch");
  const deferredMainWaitNs = toInt(capture, "deferredMainWait");
  const deferredMergeNs = toInt(capture, "deferredMerge");

  const decodeNs = toInt(rpc, "decode");
  const writeNs = toInt(rpc, "write");
  const rpcTotalNs = toInt(rpc, "total");
  const encodeNs = toInt(encode, "duration");
  const frameBytes = toInt(encode, "frameBytes");
  const maxRSS = toInt(encode, "maxRSS");

  const maxLocalId = toInt(rawBreakdown, "maxLocalId");
  const providers = {};
  const flutterChannelNs = {};
  for (const key of Object.keys(rawBreakdown)) {
    if (key.startsWith("provider.")) {
      providers[key.slice("provider.".length)] = toInt(rawBreakdown, key);
    } else if (key.startsWith("flutterChannel.")) {
      const id = key.slice("flutterChannel.".length);
      assert.ok(
        /^[1-9]\d*$/.test(id) && Number(id) <= maxLocalId,
        `Invalid flutterChannel host: ${id}`,
      );
      flutterChannelNs[id] = toInt(rawBreakdown, key);
    }
  }
  const breakdownTotalNs = toInt(rawBreakdown, "total");
  const breakdownMainTotalNs = toInt(rawBreakdown, "mainTotal");
  const windowRootsNs = toInt(rawBreakdown, "windowRoots");
  const viewNs = toInt(rawBreakdown, "view");
  const pagesNs = toInt(rawBreakdown, "pages");
  const flutterHosts =
    providers.flutter === undefined
      ? optionalInt(rawBreakdown, "flutterHosts")
      : toInt(rawBreakdown, "flutterHosts");
  assert.equal(
    flutterHosts > 0,
    providers.flutter !== undefined,
    `${reqId}: provider.flutter and flutterHosts disagree`,
  );
  const flutterInt = flutterHosts > 0 ? toInt : optionalInt;

  const a11yNodeInfoNs = optionalInt(rawBreakdown, "a11yNodeInfo");
  const a11yVirtualNs = optionalInt(rawBreakdown, "a11yVirtual");
  const composeCollectNs = optionalInt(rawBreakdown, "composeCollect");
  const composeInteropNs = optionalInt(rawBreakdown, "composeInterop");
  const composeRenderNs = optionalInt(rawBreakdown, "composeRender");
  const flutterDecodeNs = flutterInt(rawBreakdown, "flutterDecode");
  const flutterMergeNs = flutterInt(rawBreakdown, "flutterMerge");

  const providerSum = Object.values(providers).reduce((sum, v) => sum + v, 0);

  assert.equal(
    Object.keys(flutterChannelNs).length,
    flutterHosts,
    `${reqId}: flutterChannel count mismatch`,
  );
  assert.ok(
    mainLongestNs >= mainInitialNs && mainLongestNs <= Math.max(mainInitialNs, deferredMergeNs),
    `${reqId}: invalid mainLongest`,
  );
  assert.equal(breakdownTotalNs, totalNs, `${reqId}: breakdown.total != capture.total`);
  assert.equal(
    breakdownMainTotalNs,
    mainTotalNs,
    `${reqId}: breakdown.mainTotal != capture.mainTotal`,
  );
  assert.equal(mainTotalNs, mainInitialNs + deferredMergeNs, `${reqId}: mainTotal mismatch`);
  assert.ok(
    totalNs >= mainInitialNs + deferredFetchNs + deferredMainWaitNs + deferredMergeNs,
    `${reqId}: capture.total < sum of mainInitial + deferred stages`,
  );
  assert.ok(
    mainTotalNs >= windowRootsNs + viewNs + providerSum + pagesNs,
    `${reqId}: mainTotal < windowRoots + view + providers + pages`,
  );
  assert.ok(
    viewNs >= a11yNodeInfoNs + a11yVirtualNs,
    `${reqId}: view < a11yNodeInfo + a11yVirtual`,
  );
  assert.ok(
    (providers.compose ?? 0) >= composeCollectNs + composeInteropNs + composeRenderNs,
    `${reqId}: provider.compose < composeCollect + composeInterop + composeRender`,
  );
  assert.ok(
    (providers.flutter ?? 0) >= flutterMergeNs,
    `${reqId}: provider.flutter < flutterMerge`,
  );
  assert.ok(
    rpcTotalNs >= decodeNs + mainWaitNs + totalNs + encodeNs + writeNs,
    `${reqId}: rpc.total < decode + mainWait + capture.total + encode + write`,
  );
  assert.ok(frameBytes > 4, `${reqId}: invalid frameBytes ${frameBytes}`);
  if (snapshotNodeCount !== undefined) {
    assert.ok(
      maxLocalId >= snapshotNodeCount,
      `${reqId}: maxLocalId ${maxLocalId} < snapshot nodes ${snapshotNodeCount}`,
    );
  }

  return {
    requestId: reqId,
    mainTotalNs,
    mainInitialNs,
    mainLongestNs,
    mainWaitNs,
    captureTotalNs: totalNs,
    deferredRounds,
    deferredTasks,
    deferredFetchNs,
    deferredMainWaitNs,
    deferredMergeNs,
    decodeNs,
    encodeNs,
    writeNs,
    rpcTotalNs,
    frameBytes,
    maxRSS,
    breakdown: {
      totalNs: breakdownTotalNs,
      mainTotalNs: breakdownMainTotalNs,
      windowRootsNs,
      viewNs,
      providers,
      pagesNs,
      a11yNodeInfoNs,
      a11yNodeInfoCalls: optionalInt(rawBreakdown, "a11yNodeInfoCalls"),
      a11yVirtualNs,
      a11yVirtualNodes: optionalInt(rawBreakdown, "a11yVirtualNodes"),
      composeHosts: optionalInt(rawBreakdown, "composeHosts"),
      composeNodes: optionalInt(rawBreakdown, "composeNodes"),
      composeCollectNs,
      composeInteropNs,
      composeRenderNs,
      flutterHosts,
      flutterChannelNs,
      flutterNodes: optionalInt(rawBreakdown, "flutterNodes"),
      flutterDecodeNs,
      flutterMergeNs,
      maxLocalId,
    },
  };
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

function aggregateMetricsMs(items, reducer) {
  const out = {};
  for (const [name, selector] of SUMMARY_METRIC_SELECTORS) {
    out[name] = Number((reducer(items.map(selector)) / 1e6).toFixed(2));
  }
  return out;
}

export function summarizeSeries(series) {
  const first = series[0];
  const rest = series.length > 1 ? series.slice(1) : series;
  return {
    runs: series.length,
    nodes: first.nodes,
    firstMs: aggregateMetricsMs([first], (values) => values[0]),
    medianMs: aggregateMetricsMs(rest, median),
    frameBytes: {
      min: Math.min(...series.map((s) => s.frameBytes)),
      max: Math.max(...series.map((s) => s.frameBytes)),
    },
    maxRssMiB: Number((Math.max(...series.map((s) => s.maxRSS)) / (1024 * 1024)).toFixed(2)),
  };
}

function waitNewRecord(device, since, requestId) {
  const deadline = Date.now() + PERF_LOG_TIMEOUT_MS;
  while (true) {
    const entry = parseAndroidPerfLog(readPerfLog(device, since), requestId)[requestId];
    if (entry?.rpc) return entry;
    if (Date.now() >= deadline) {
      throw new Error(`Timed out waiting for MobileUsePerf request ${requestId}`);
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15);
  }
}

function parseArgs(argv) {
  const opts = {
    device: undefined,
    app: "io.github.mimichunterz.mobileuse.demo",
    runs: 11,
    out: undefined,
    keepProp: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--device") opts.device = argv[++i];
    else if (arg === "--app") opts.app = argv[++i];
    else if (arg === "--runs") opts.runs = Number.parseInt(argv[++i], 10);
    else if (arg === "--out") opts.out = argv[++i];
    else if (arg === "--keep-prop") opts.keepProp = true;
    else throw new Error(`Unknown option: ${arg}`);
  }
  assert.ok(Number.isInteger(opts.runs) && opts.runs >= 1, "--runs must be a positive integer");
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const device = pickDevice(opts.device);
  const model = adb(device, "shell", "getprop", "ro.product.model").trim();
  const release = adb(device, "shell", "getprop", "ro.build.version.release").trim();
  const sdk = adb(device, "shell", "getprop", "ro.build.version.sdk").trim();

  const series = [];
  const lock = mobileuse("lock", "-d", device).lockId;
  let previousProp;
  try {
    previousProp = adb(device, "shell", "getprop", PERF_PROP).replace(/\r?\n$/, "");
    adb(device, "shell", "setprop", PERF_PROP, "1");
    for (let i = 0; i < opts.runs; i += 1) {
      const since = adb(device, "shell", "date", "+%s.%N").trim();
      const started = process.hrtime.bigint();
      const view = mobileuse("tree", "--format", "json", "--lock", lock, "--app", opts.app);
      const cliNs = Number(process.hrtime.bigint() - started);
      const full = JSON.parse(readFileSync(view.snapshotPath, "utf8"));
      assert.equal(view.snapshotId, full.snapshotId);
      const nodeCount = walkCount(full.tree);
      const reqId = snapshotRequestId(view.snapshotPath);
      const entry = waitNewRecord(device, since, reqId);
      const validated = normalizeAndValidateRecord(reqId, entry, nodeCount);
      series.push({
        snapshotId: full.snapshotId,
        nodes: nodeCount,
        cliNs,
        ...validated,
      });
    }
    const uniqueSnapshots = new Set(series.map((item) => item.snapshotId));
    assert.equal(uniqueSnapshots.size, series.length, "Expected fresh snapshotId per capture");
  } finally {
    try {
      if (!opts.keepProp && previousProp !== undefined) {
        const quoted = `'${previousProp.replaceAll("'", "'\\''")}'`;
        adb(device, "shell", "setprop", PERF_PROP, quoted);
      }
    } finally {
      mobileuse("unlock", "--lock", lock);
    }
  }

  const report = {
    device,
    model,
    androidRelease: release,
    sdkInt: Number.parseInt(sdk, 10),
    app: opts.app,
    summary: summarizeSeries(series),
    captures: series,
  };
  if (opts.out) {
    writeFileSync(opts.out, `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(JSON.stringify(report.summary, null, 2));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main();
}
