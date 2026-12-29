import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { locateToolchain } from "./android/build-locate.ts";
import { buildCli } from "./shared/build.ts";
import { type RunEnvironment, runEnv } from "./shared/run.ts";
import { loadScenarios } from "./shared/scenarios.ts";
import {
  checkSelection,
  collect,
  counts,
  exactPattern,
  readBatch,
  verifyIOSVersion,
  verifyResults,
  vitestArgs,
} from "./shared/selection.ts";
import { measure, startPhase } from "./shared/timing.ts";
import { suitePlan } from "./suites.ts";

const root = resolve(import.meta.dirname, "..");
const [mode, ...args] = process.argv.slice(2);
const { positionals, values } = parseArgs({
  args,
  allowPositionals: true,
  options: {
    platform: { type: "string" },
    device: { type: "string" },
    "second-device": { type: "string" },
    "android-device": { type: "string" },
    suite: { type: "string", multiple: true },
    plan: { type: "string" },
    "dry-run": { type: "boolean" },
    case: { type: "string" },
    test: { type: "string" },
    full: { type: "boolean" },
    list: { type: "boolean" },
    from: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
const usage = `pnpm e2e <android|ios|flutter> [--platform android|ios] [--device ID]
         [--list | --suite NAME ... | --case SCENE | --plan FILE | --full] [--test PATTERN] [--dry-run]
         [--second-device UDID] [--android-device SERIAL]
pnpm review <android|ios|flutter> [--platform android|ios] [--device ID] [--list | --case SCENE]
pnpm review --from path/to/review.html`;
if (values.help) {
  console.log(usage);
  process.exit(0);
}

function output(command: string, ...args: string[]) {
  return execFileSync(command, args, { cwd: root, encoding: "utf8" }).trim();
}

function devices(platform: string, target?: string): { online: string[]; iosVersion?: string } {
  if (platform === "android") {
    const online = output("adb", "devices")
      .split("\n")
      .flatMap((line) => line.match(/^(\S+)\s+device$/)?.[1] ?? []);
    return { online };
  }
  const { MOBILEUSE_E2E_IOS_RUNTIME: runtime } = process.env;
  if (runtime && target) {
    // CI already resolved a unique UDID from the runtime-specific list. Validate
    // that exact live simulator without traversing every installed runtime again.
    const iosVersion = output("xcrun", "simctl", "getenv", target, "SIMULATOR_RUNTIME_VERSION");
    verifyIOSVersion(runtime, iosVersion);
    console.log(`[e2e] iOS ${iosVersion} on ${target}`);
    return { online: [target], iosVersion };
  }
  const { devices } = JSON.parse(output("xcrun", "simctl", "list", "devices", "booted", "--json"));
  const online = Object.entries<{ udid: string }[]>(devices)
    .filter(([key]) => key.includes(".iOS-"))
    .flatMap(([, items]) => items.map((item) => item.udid));
  return { online };
}

function directory(name: string) {
  const parent = join(root, "artifacts");
  mkdirSync(parent, { recursive: true });
  return mkdtempSync(join(parent, `${new Date().toISOString().replaceAll(":", "-")}-${name}-`));
}

async function main() {
  const review = mode === "review";
  if (values.from !== undefined) {
    assert(review && !positionals.length && Object.keys(values).length === 1, usage);
    const html = readFileSync(values.from, "utf8");
    const data = html.match(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/)?.[1];
    assert(data, "Missing embedded MobileUse review data");
    buildCli(root);
    const { writeReview } = await import("./review.ts");
    await writeReview(join(directory("offline"), "review.html"), JSON.parse(data));
    return;
  }
  for (const [key, value] of Object.entries(values)) {
    if (typeof value === "string") assert(value.trim(), `Empty --${key}`);
  }
  const [app] = positionals;
  assert(
    (app === "android" || app === "ios" || app === "flutter") && positionals.length === 1,
    usage,
  );
  const platform = app === "flutter" ? values.platform : app;
  assert(platform === "ios" || platform === "android", "Flutter requires --platform android|ios");
  assert(app === "flutter" || !values.platform, usage);
  assert(
    [values.suite, values.case, values.full, values.plan].filter((x) => x !== undefined).length <=
      1,
    usage,
  );
  assert(!review || (!values.suite && !values.test && !values.full && !values.plan), usage);
  assert(!values.plan || !values.test, usage);
  const batch = values.plan
    ? readBatch(JSON.parse(readFileSync(values.plan, "utf8")), app, platform)
    : undefined;
  const pattern = batch?.only ? exactPattern(batch.only) : values.test;
  if (values.list || values.case !== undefined) {
    const scenes = loadScenarios(app, platform).filter((scene) => scene.report);
    if (values.list) {
      assert(
        Object.keys(values).every((key) => key === "list" || key === "platform"),
        usage,
      );
      for (const scene of scenes) console.log([scene.id, scene.group, scene.title].join("\t"));
      return;
    }
    assert(
      scenes.some((scene) => scene.id === values.case),
      `Unknown ${app} scene: ${values.case}. Use --list to see available cases.`,
    );
  }
  const plan = suitePlan(
    app,
    platform,
    review || values.case !== undefined ? ["catalog"] : (batch?.suites ?? values.suite),
    values.full,
  );
  const { selected, requiresPair, isolation, offline } = plan;
  assert(!values["second-device"] || requiresPair, "--second-device requires multi or isolation");
  assert(!values["android-device"] || isolation, "--android-device requires isolation");
  if (values["dry-run"]) {
    assert(!review && !values.test, "--dry-run lists suites without running a test filter");
    console.log(JSON.stringify({ ...plan, scene: values.case, only: batch?.only }));
    return;
  }
  const second = requiresPair
    ? (values["second-device"] ?? runEnv.MOBILEUSE_E2E_SECOND_DEVICE)
    : undefined;
  const android = isolation
    ? (values["android-device"] ?? runEnv.MOBILEUSE_E2E_ANDROID_DEVICE)
    : undefined;
  if (requiresPair) assert(second, "Specify --second-device UDID");
  if (isolation) assert(android, "Specify --android-device SERIAL for isolation");
  const dir = directory(app === "flutter" ? `flutter-${platform}` : app);
  const requested = values.device ?? runEnv.MOBILEUSE_E2E_DEVICE;
  const { online, iosVersion } = offline
    ? { online: [] }
    : measure(dir, "devices", () => devices(platform, second ? undefined : requested));
  const device = offline ? undefined : (requested ?? (online.length === 1 ? online[0] : undefined));
  if (!offline)
    assert(
      device && online.includes(device),
      `Choose an online ${platform} device with --device. Online: ${online.join(", ")}`,
    );
  if (second)
    assert(
      device !== second && online.includes(second),
      "Expected a distinct booted second device",
    );
  if (android)
    assert(devices("android").online.includes(android), "Expected an online Android device");
  const report = review ? join(dir, "review.html") : undefined;
  const env = {
    ...process.env,
    MOBILEUSE_E2E_DEVICE: device,
    MOBILEUSE_E2E_SECOND_DEVICE: second,
    MOBILEUSE_E2E_ANDROID_DEVICE: android,
    MOBILEUSE_E2E_PLATFORM: platform,
    MOBILEUSE_E2E_CASE: values.case,
    MOBILEUSE_E2E_RUN_DIR: dir,
    MOBILEUSE_E2E_REVIEW: report,
  } satisfies RunEnvironment;
  const { RUNNER_OS, DEVELOPER_DIR } = process.env;
  writeFileSync(
    join(dir, "run.json"),
    JSON.stringify(
      {
        app,
        platform,
        iosVersion,
        device,
        second,
        android,
        selected,
        only: batch?.only,
        args,
        xmlLocate:
          app === "android" && selected.some((name) => name === "locate" || name === "locate-apk")
            ? locateToolchain()
            : undefined,
        runner: RUNNER_OS ?? process.platform,
        arch: process.arch,
        xcode: DEVELOPER_DIR,
        revision: output("git", "rev-parse", "HEAD"),
      },
      null,
      2,
    ),
  );
  console.log(
    `Running ${app} ${device ? `on ${device}` : "offline"}: ${selected.join(", ")}\n${dir}`,
  );
  const built = startPhase(dir, "cli");
  try {
    const state = buildCli(root);
    built(true, state);
  } catch (error) {
    built(false);
    throw error;
  }
  const files = selected.map((name) => `e2e/${app}/${name}.e2e.ts`);
  const filters = [...files, ...(pattern ? ["-t", pattern] : [])];
  const tests = measure(dir, "collect", () => collect(root, env, filters));
  const expected = tests.map(({ file, name }) => ({ file, name }));
  // A local free-form filter across the default set may select only one file.
  checkSelection(expected, values.test && !values.suite ? [] : files, batch?.only);
  writeFileSync(join(dir, "expected.json"), JSON.stringify(expected, null, 2));
  const { withKotlin } = await import("./shared/kotlin.ts");
  const result = withKotlin(dir, platform, tests, () => {
    const finished = startPhase(dir, "vitest");
    const result = spawnSync(
      "pnpm",
      [
        "exec",
        "vitest",
        "run",
        ...vitestArgs,
        "--reporter=default",
        "--reporter=json",
        `--outputFile.json=${join(dir, "results.json")}`,
        ...filters,
      ],
      { cwd: root, env, stdio: "inherit" },
    );
    finished(result.status === 0);
    return result;
  });
  const resultFile = join(dir, "results.json");
  const results = existsSync(resultFile) ? JSON.parse(readFileSync(resultFile, "utf8")) : undefined;
  const coverage = counts(root, expected, results);
  writeFileSync(join(dir, "coverage.json"), JSON.stringify(coverage, null, 2));
  const { GITHUB_STEP_SUMMARY: summary } = process.env;
  if (batch && summary) {
    const lines = [
      `#### ${app} on ${iosVersion ? `iOS ${iosVersion}` : platform}`,
      "",
      "| Suite | Planned | Passed | Failed | Skipped | Missing | Duplicate |",
      "|---|---:|---:|---:|---:|---:|---:|",
      ...coverage.map(
        (row) =>
          `| ${row.file} | ${row.planned} | ${row.passed} | ${row.failed} | ${row.skipped} | ${row.missing} | ${row.duplicate} |`,
      ),
      "",
      "",
    ];
    appendFileSync(summary, lines.join("\n"));
  }
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  assert(results, "Missing Vitest results");
  const passed = verifyResults(root, expected, results, Boolean(pattern));
  const { MOBILEUSE_E2E_RECEIPT: receipt } = process.env;
  if (receipt) {
    assert(batch, "CI receipts require a plan");
    const timings = readFileSync(join(dir, "timings.jsonl"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    writeFileSync(
      receipt,
      JSON.stringify({ app, platform, device, iosVersion, expected, passed, timings }),
      {
        flag: "wx",
      },
    );
  }
  if (report) assert(existsSync(report), `Missing report: ${report}`);
}
await main();
