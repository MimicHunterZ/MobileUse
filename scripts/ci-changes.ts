import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { comparison, isDocumentation, planE2E } from "./ci-e2e.ts";
import { devicePlan, macMatrix } from "./ci-matrix.ts";

const all = ["android", "ios", "simulators", "dart", "flutter_android"] as const;
type Check = (typeof all)[number];

// An empty list is reserved for documentation covered by version:check and docs.test.ts.
function affected(path: string): readonly Check[] {
  const under = (...dirs: string[]) => dirs.some((dir) => path.startsWith(`${dir}/`));
  if (isDocumentation(path)) return [];

  if (
    under(
      "demos/android",
      "e2e/android",
      "e2e/compose",
      "sdk/android/mobileuse-compose",
      "sdk/android/xml-locate-plugin",
      "sdk/android/central",
      "sdk/android/maven-test",
    ) ||
    /^e2e\/android-performance(\.test)?\.mjs$/.test(path) ||
    path === "sdk/android/check-maven.py"
  ) {
    return ["android"];
  }
  if (under("sdk/android/mobileuse-flutter", "sdk/flutter/mobileuse_flutter/android")) {
    return ["flutter_android"];
  }
  // The Flutter debug host compiles the SDK's protocol, core, transport and sdk sources.
  if (under("sdk/android")) return ["android", "flutter_android"];

  if (under("sdk/flutter/mobileuse_flutter/ios", "sdk/ios/Tests")) return ["ios"];
  if (under("sdk/ios") || path === "Package.swift" || path === "MobileUse.podspec") {
    return ["ios", "simulators"];
  }
  if (under("demos/ios", "e2e/ios") || path === "scripts/test-indigo.sh") return ["simulators"];
  if (
    under(
      "demos/flutter",
      "e2e/flutter",
      "sdk/flutter/mobileuse_flutter/lib",
      "sdk/flutter/mobileuse_flutter/test",
      "sdk/flutter/ui_packages_test",
    )
  ) {
    return ["dart"];
  }

  // Shared CLI changes exercise Android APK checks and both iOS simulator suites.
  if (
    /^packages\/(cli|mobileuse-daemon|rpc)\/(src|native|skill|test)\//.test(path) ||
    under(".agents/skills/mobileuse", "e2e/shared")
  ) {
    return ["android", "simulators"];
  }
  // This includes protocol, version, lockfile and workflow changes.
  return all;
}

export function selectChecks(paths: string[]) {
  const checks = new Set(paths.length ? paths.flatMap(affected) : all);
  return {
    docs_only: checks.size === 0,
    android: checks.has("android"),
    ios: checks.has("ios"),
    simulators: checks.has("simulators"),
    dart: checks.has("dart"),
    flutter_android: checks.has("flutter_android"),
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

export function workflowPlan(paths: string[], union = true) {
  const old = selectChecks(paths);
  const plan = devicePlan(paths, union ? old : undefined);
  const checks = plan.full ? selectChecks([]) : old;
  const matrix = macMatrix(plan);
  const mac = matrix.filter((row) => !row.tarball);
  const installed = matrix.filter((row) => row.tarball);
  const apk = plan.jobs.filter((job) => job.runtime === "offline").map(({ id }) => ({ id }));
  const android = plan.jobs.some((job) => job.id === "android-device");
  const tarball = installed.length > 0;
  const darwin =
    (union && checks.simulators) ||
    plan.full ||
    tarball ||
    paths.some((path) =>
      /^(packages\/mobileuse-daemon\/(src\/(logs\/(ios|platform)|input\/(doubletap|simulator-input)|discovery\/simctl-backend)|native\/(console|indigo|orientation|doubletap))|scripts\/test-indigo\.sh)/.test(
        path,
      ),
    );
  const required = {
    changes: true,
    typescript: !checks.docs_only,
    android: checks.android,
    ios: checks.ios,
    flutter: checks.dart || checks.flutter_android,
    "mac-host": darwin,
    "android-device": android,
    apk: apk.length > 0,
    simulator: mac.length > 0,
    installed: tarball,
  };
  const gate = { required, jobs: plan.jobs, versions: required.flutter ? flutterVersions : [] };
  return { checks, gate, plan, mac, installed, apk };
}

export type Gate = ReturnType<typeof workflowPlan>["gate"];

function report(paths: string[], workflow: ReturnType<typeof workflowPlan>) {
  const { checks, plan } = workflow;
  const scope = checks.docs_only ? "Documentation only" : plan.full ? "Full CI" : "Incremental CI";
  const lines = [
    `**${scope}**`,
    comparison(paths, checks),
    "#### Required E2E jobs (union during migration)",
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
  if (plan.manual.length) {
    lines.push("", "#### Additional checks requiring dedicated devices (not run by CI)", "");
    for (const { id, host, reason } of plan.manual) {
      const [app, suite] = id.split("/");
      const extra =
        host === "flutter-android"
          ? " --platform android"
          : ' --second-device "$SECOND_UDID"' +
            (suite === "isolation" ? ' --android-device "$SERIAL"' : "");
      lines.push(`- ${reason} · \`pnpm e2e ${app} --suite ${suite}${extra}\``);
    }
  }
  lines.push("", "#### Selection details", "");
  for (const { id, paths: reasons } of planE2E(paths).affected) {
    const safe = reasons.map((path) => path.replace(/[^a-zA-Z0-9_./-]/g, "?")).join(", ");
    lines.push(`- \`${id}\` ← \`${safe.slice(0, 400)}\``);
  }
  return `${lines.join("\n")}\n`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const preview = process.argv[2] === "--dry-run";
  const paths = preview ? process.argv.slice(3) : changedFiles();
  if (preview) {
    console.log(
      JSON.stringify(
        {
          union: workflowPlan(paths).gate,
          targeted: workflowPlan(paths, false).gate,
          manual: devicePlan(paths).manual,
        },
        null,
        2,
      ),
    );
    process.exit(0);
  }
  const workflow = workflowPlan(paths);
  const { checks, gate, mac, installed, apk } = workflow;
  const outputs = Object.entries({ ...checks, gate, mac, installed, apk })
    .map(([key, value]) => `${key}=${JSON.stringify(value)}\n`)
    .join("");
  process.stdout.write(outputs);
  const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env;
  if (output) appendFileSync(output, outputs);
  if (summary) appendFileSync(summary, report(paths, workflow));
}
