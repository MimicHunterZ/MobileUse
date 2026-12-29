import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  isAndroidTouchHelper,
  isDocumentation,
  isGesturePlanning,
  planE2E,
  unmappedSuites,
} from "./ci-e2e.ts";
import { devicePlan, macMatrix } from "./ci-matrix.ts";

const all = [
  "android",
  "ios",
  "ios_bridge",
  "dart",
  "flutter_android",
  "darwin",
  "tarball",
] as const;
type Check = (typeof all)[number];

// Host checks augment the Linux workspace check. The device plan owns the fallback
// for unknown changes as well as the decision to install a tarball on a simulator.
function affected(path: string): readonly Check[] {
  const under = (...dirs: string[]) => dirs.some((dir) => path.startsWith(`${dir}/`));
  if (isDocumentation(path)) return [];
  if (
    under(
      ".agents/skills/mobileuse",
      "packages/cli/skill",
      "scripts/skills",
      "packages/cli/native",
    ) ||
    ["packages/cli/src/skill.ts", "scripts/npm-check.ts"].includes(path)
  )
    return ["tarball"];
  if (under("sdk/android/mobileuse-flutter", "sdk/flutter/mobileuse_flutter/android"))
    return ["flutter_android"];
  if (
    under(
      "demos/android",
      "e2e/compose",
      "sdk/android/mobileuse-compose",
      "sdk/android/xml-locate-plugin",
      "sdk/android/central",
      "sdk/android/maven-test",
    ) ||
    path === "sdk/android/check-maven.py" ||
    /^sdk\/android\/[^/]+\/src\/(test|androidTest)\//.test(path)
  )
    return ["android"];
  // The Flutter Android bridge compiles sources from the core, transport and SDK modules.
  if (under("sdk/android")) return ["android", "flutter_android"];
  if (under("sdk/ios/locate")) return [];
  if (under("sdk/ios/Tests", "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter/Tests"))
    return ["ios"];
  if (
    under("sdk/ios", "sdk/flutter/mobileuse_flutter/ios") ||
    path === "Package.swift" ||
    path === "MobileUse.podspec"
  )
    return ["ios", "ios_bridge"];
  if (under("sdk/flutter", "demos/flutter")) return ["dart"];
  if (path === "scripts/test-indigo.sh") return ["darwin"];
  if (under("packages/mobileuse-daemon/native"))
    return isAndroidTouchHelper(path) ? ["tarball"] : ["darwin"];
  if (
    /^packages\/mobileuse-daemon\/src\/(logs\/(ios|platform)|input\/(doubletap|simulator-input))/.test(
      path,
    )
  )
    return ["darwin"];
  return [];
}

export function selectChecks(paths: string[], plan = devicePlan(paths)) {
  const checks = new Set(plan.full ? all : paths.flatMap(affected));
  if (plan.jobs.some((job) => job.batches.some((b) => b.suites.includes("package"))))
    checks.add("tarball");
  return {
    docs_only: paths.length > 0 && paths.every(isDocumentation),
    android: checks.has("android"),
    ios: checks.has("ios"),
    ios_bridge: checks.has("ios_bridge"),
    dart: checks.has("dart"),
    flutter_android: checks.has("flutter_android"),
    darwin: checks.has("darwin"),
    tarball: checks.has("tarball"),
  };
}

function changedFiles(): string[] {
  const { GITHUB_EVENT_NAME: name, GITHUB_EVENT_PATH: file } = process.env;
  if (name !== "pull_request" || !file) return [];
  try {
    const { base, head } = JSON.parse(readFileSync(file, "utf8")).pull_request;
    const valid = (sha: unknown) => typeof sha === "string" && /^(?!0{40}$)[0-9a-f]{40}$/.test(sha);
    if (!valid(base.sha) || !valid(head.sha)) return [];

    // Treat moves as delete + add so both the old and new owners get checked.
    const range = `${base.sha}...${head.sha}`;
    return execFileSync("git", ["diff", "--name-only", "--no-renames", "-z", range, "--"], {
      encoding: "utf8",
    })
      .split("\0")
      .filter(Boolean);
  } catch {
    console.warn("Cannot determine changed files. Running full CI.");
    return [];
  }
}

export const flutterVersions = ["3.35.0", "3.47.6", "3.50.3"];

function usesOslogReplay(path: string) {
  return (
    path === "demos/ios/Sources/Host/Console.swift" ||
    /^packages\/mobileuse-daemon\/src\/logs\/(ios|ios-events|platform|query)\.ts$/.test(path) ||
    /^packages\/mobileuse-daemon\/test\/(fixtures\/oslog\/.+|oslog-replay\.test\.ts|log-replay\.ts)$/.test(
      path,
    ) ||
    /^packages\/cli\/src\/((commands|definitions)\/logs|log-pipe|execute|index|bin)\.ts$/.test(path)
  );
}

function usesSnapshotReplay(path: string) {
  if (isDocumentation(path) || path.endsWith(".test.ts")) return false;
  if (
    path === "Package.swift" ||
    isGesturePlanning(path) ||
    path.startsWith("sdk/ios/Sources/") ||
    path.startsWith("sdk/ios/Tests/SnapshotReplay/")
  )
    return true;
  if (
    /^e2e\/ios\/(gestures|nodes|interactions|swiftui|layout)\.ts$/.test(path) ||
    /^demos\/ios\/Sources\/Host\/(Demo|Interactions|SwiftUISample|SwiftUILayout)\.swift$/.test(
      path,
    ) ||
    path.startsWith("packages/snapshot-test/src/") ||
    path === "demos/ios/scenarios.json"
  )
    return true;
  if (path.startsWith("packages/cli/src/"))
    return /^(bin|index|execute|output|call-daemon|daemon-client|argv|definitions\/(commands|tree|targets|runtime|options))\.ts$/.test(
      path.slice("packages/cli/src/".length),
    );
  if (!path.startsWith("packages/mobileuse-daemon/src/")) return false;
  const file = path.slice("packages/mobileuse-daemon/src/".length);
  return /^(server|lock-manager|discovery\/simctl-backend|session\/.+|input\/(live-resolver|input-display)|snapshot\/(find|changes|ref-space|snapshot-.+)|tree\/tree-.+)\.ts$/.test(
    file,
  );
}

export function workflowPlan(paths: string[]) {
  const plan = devicePlan(paths);
  const checks = selectChecks(paths, plan);
  const matrix = macMatrix(plan);
  const mac = matrix.filter((row) => !row.tarball);
  const installed = matrix.filter((row) => row.tarball);
  const apk = plan.jobs.filter((job) => job.runtime === "offline").map(({ id }) => ({ id }));
  const android = plan.jobs.some((job) => job.id === "android-device");
  const snapshotReplay = plan.full || paths.some(usesSnapshotReplay);
  const oslogReplay = plan.full || paths.some(usesOslogReplay);
  const required = {
    changes: true,
    typescript: !checks.docs_only,
    android: checks.android,
    ios: checks.ios,
    flutter: checks.dart || checks.flutter_android,
    "mac-host": checks.darwin || checks.tarball || snapshotReplay || oslogReplay,
    "android-device": android,
    apk: apk.length > 0,
    simulator: mac.length > 0,
    installed: installed.length > 0,
  };
  const gate = {
    required,
    snapshotReplay,
    oslogReplay,
    jobs: plan.jobs,
    // Reuse the Flutter SDK already installed for iOS E2E whenever possible.
    // A Swift-only change must still compile the bridge without booting iOS.
    iosBridge: checks.ios_bridge ? (mac.find((row) => row.flutter)?.id ?? "ios") : null,
    versions: required.flutter ? flutterVersions : [],
    unmapped: unmappedSuites(paths).length,
  };
  return { checks, gate, plan, mac, installed, apk };
}

export type Gate = ReturnType<typeof workflowPlan>["gate"];

function report(paths: string[], workflow: ReturnType<typeof workflowPlan>) {
  const { checks, plan } = workflow;
  const scope = checks.docs_only ? "Documentation only" : plan.full ? "Full CI" : "Incremental CI";
  const lines = [
    `**${scope}**`,
    "",
    ...(workflow.gate.snapshotReplay ? ["iOS snapshot replay on `mac-host`", ""] : []),
    ...(workflow.gate.oslogReplay ? ["iOS log replay on `mac-host`", ""] : []),
    ...(workflow.gate.iosBridge
      ? [`Swift bridge compilation: \`${workflow.gate.iosBridge}\``, ""]
      : []),
    `Selected jobs: ${Object.entries(workflow.gate.required)
      .filter(([, run]) => run)
      .map(([name]) => name)
      .join(", ")}`,
    `Skipped jobs: ${
      Object.entries(workflow.gate.required)
        .filter(([, run]) => !run)
        .map(([name]) => name)
        .join(", ") || "none"
    }`,
    "",
    "#### Required E2E jobs",
    "",
    ...plan.jobs.map(
      (job) =>
        `- \`${job.id}\` · ${[
          ...(job.instrumentation ? ["Android instrumentation"] : []),
          ...job.batches.map(
            (b) => `${b.app}/${b.suites.join(", ")}${b.only ? ` (${b.only.join(", ")})` : ""}`,
          ),
        ].join(" · ")}`,
    ),
  ];
  if (!plan.jobs.length) lines.push("No device or APK tests selected.");
  for (const path of unmappedSuites(paths)) {
    lines.push(
      `- Missing suite registration or migration: \`${path.replace(/[^a-zA-Z0-9_./-]/g, "?")}\``,
    );
  }
  if (plan.manual.length) {
    lines.push("", "#### Additional checks requiring dedicated devices (not run by CI)", "");
    const { GITHUB_SHA: revision } = process.env;
    if (revision && /^[0-9a-f]{40}$/.test(revision)) lines.push(`Checkout: \`${revision}\``, "");
    for (const { id, host, reason } of plan.manual) {
      const [app, suite] = id.split("/");
      const extra =
        host === "flutter-android"
          ? ' --platform android --device "$SERIAL"'
          : ' --device "$UDID" --second-device "$SECOND_UDID"' +
            (suite === "isolation" ? ' --android-device "$SERIAL"' : "");
      lines.push(`- ${reason} · \`pnpm e2e ${app} --suite ${suite}${extra}\``);
    }
  }
  lines.push("", "#### Selection details", "");
  if (plan.full) {
    const reasons = paths
      .filter((path) => planE2E([path]).full)
      .map((path) => path.replace(/[^a-zA-Z0-9_./-]/g, "?"));
    lines.push(
      `- Full CI: ${reasons.length ? reasons.join(", ").slice(0, 400) : "no reliable PR diff or full workflow event"}`,
    );
  }
  for (const { id, paths: reasons } of planE2E(paths).affected) {
    const safe = reasons.map((path) => path.replace(/[^a-zA-Z0-9_./-]/g, "?")).join(", ");
    lines.push(`- \`${id}\` ← \`${safe.slice(0, 400)}\``);
  }
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const preview = process.argv[2] === "--dry-run";
  const paths = preview ? process.argv.slice(3) : changedFiles();
  const workflow = workflowPlan(paths);
  if (preview) {
    console.log(
      JSON.stringify(
        {
          ...workflow.gate,
          full: workflow.plan.full,
          checks: workflow.checks,
          manual: workflow.plan.manual,
          affected: planE2E(paths).affected,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }
  const { checks, gate, mac, installed, apk } = workflow;
  const outputs = Object.entries({ ...checks, gate, mac, installed, apk })
    .map(([key, value]) => `${key}=${JSON.stringify(value)}\n`)
    .join("");
  process.stdout.write(outputs);
  const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env;
  if (output) appendFileSync(output, outputs);
  if (summary) appendFileSync(summary, report(paths, workflow));
}
