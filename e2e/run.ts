import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { locateToolchain } from "./android/build-locate.ts";
import { buildCli } from "./shared/build.ts";
import { type RunEnvironment, runEnv } from "./shared/run.ts";
import { loadScenarios } from "./shared/scenarios.ts";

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
    suite: { type: "string" },
    case: { type: "string" },
    test: { type: "string" },
    full: { type: "boolean" },
    list: { type: "boolean" },
    from: { type: "string" },
    help: { type: "boolean", short: "h" },
  },
});
const usage = `pnpm e2e <android|ios|flutter> [--platform android|ios] [--device ID]
         [--list | --suite NAME | --case SCENE | --full] [--test PATTERN]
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

function devices(platform: string): string[] {
  if (platform === "android") {
    return output("adb", "devices")
      .split("\n")
      .flatMap((line) => line.match(/^(\S+)\s+device$/)?.[1] ?? []);
  }
  const { devices } = JSON.parse(output("xcrun", "simctl", "list", "devices", "booted", "--json"));
  return Object.entries<{ udid: string }[]>(devices)
    .filter(([key]) => key.includes(".iOS-"))
    .flatMap(([, items]) => items.map((item) => item.udid));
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
    [values.suite, values.case, values.full].filter((x) => x !== undefined).length <= 1,
    usage,
  );
  assert(!review || (!values.suite && !values.test && !values.full), usage);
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
  const suite = review || values.case !== undefined ? "catalog" : values.suite;
  const allSuites = readdirSync(join(root, "e2e", app))
    .filter(
      (name) => name.endsWith(".e2e.ts") && !(platform === "ios" && name === "release.e2e.ts"),
    )
    .map((name) => name.slice(0, -".e2e.ts".length))
    .sort();
  const explicitOnly = new Set(["locate-apk", "logs-crash"]);
  const special = ["multi", "isolation", "package"];
  const standalone = new Set([
    ...special,
    "startup",
    "geometry",
    "occlusion",
    "pages",
    "lifecycle",
    "swipe",
    "release",
  ]);
  if (app === "ios") standalone.add("locate");
  const selected =
    suite !== undefined
      ? [suite]
      : allSuites.filter(
          (name) => !explicitOnly.has(name) && (values.full || !standalone.has(name)),
        );
  assert(
    selected.length && selected.every((name) => allSuites.includes(name)),
    `Available suites: ${allSuites.join(", ")}`,
  );
  const acceptsPair = selected.some((name) => special.includes(name));
  const requiresPair = selected.some((name) => name === "multi" || name === "isolation");
  const isolation = selected.includes("isolation");
  assert(
    !values["second-device"] || acceptsPair,
    "--second-device requires multi, package or isolation",
  );
  assert(!values["android-device"] || isolation, "--android-device requires isolation");
  const second = acceptsPair
    ? (values["second-device"] ?? runEnv.MOBILEUSE_E2E_SECOND_DEVICE)
    : undefined;
  const android = isolation
    ? (values["android-device"] ?? runEnv.MOBILEUSE_E2E_ANDROID_DEVICE)
    : undefined;
  if (requiresPair) assert(second, "Specify --second-device UDID");
  if (isolation) assert(android, "Specify --android-device SERIAL for isolation");
  const offline = selected.every((name) => name === "release" || name === "locate-apk");
  const online = offline ? [] : devices(platform);
  const device = offline
    ? undefined
    : (values.device ??
      runEnv.MOBILEUSE_E2E_DEVICE ??
      (online.length === 1 ? online[0] : undefined));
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
  if (android) assert(devices("android").includes(android), "Expected an online Android device");
  const dir = directory(app === "flutter" ? `flutter-${platform}` : app);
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
  writeFileSync(
    join(dir, "run.json"),
    JSON.stringify(
      {
        app,
        platform,
        device,
        second,
        android,
        selected,
        args,
        xmlLocate:
          app === "android" && selected.some((name) => name === "locate" || name === "locate-apk")
            ? locateToolchain()
            : undefined,
        revision: output("git", "rev-parse", "HEAD"),
      },
      null,
      2,
    ),
  );
  console.log(
    `Running ${app} ${device ? `on ${device}` : "offline"}: ${selected.join(", ")}\n${dir}`,
  );
  buildCli(root);
  const result = spawnSync(
    "pnpm",
    [
      "exec",
      "vitest",
      "run",
      "--config",
      "e2e/vitest.config.ts",
      "--reporter=default",
      "--reporter=json",
      `--outputFile.json=${join(dir, "results.json")}`,
      ...selected.map((name) => `e2e/${app}/${name}.e2e.ts`),
      ...(values.test ? ["-t", values.test] : []),
    ],
    { cwd: root, env, stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    return;
  }
  const results = JSON.parse(readFileSync(join(dir, "results.json"), "utf8"));
  assert(results.numPassedTests > 0, "No tests matched the selection");
  if (report) assert(existsSync(report), `Missing report: ${report}`);
}
await main();
