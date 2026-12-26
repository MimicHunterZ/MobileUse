import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

const all = ["android", "ios", "simulators", "dart", "flutter_android"] as const;
type Check = (typeof all)[number];

// An empty list is reserved for documentation covered by version:check and docs.test.ts.
function affected(path: string): readonly Check[] {
  const under = (...dirs: string[]) => dirs.some((dir) => path.startsWith(`${dir}/`));
  if (
    /^(AGENTS|GLOSSARY|README|README\.zh-CN)\.md$/.test(path) ||
    (under("docs") && path.endsWith(".md")) ||
    /^(sdk\/(android|ios|flutter)|e2e(\/[^/]+)*)\/README\.md$/.test(path)
  ) {
    return [];
  }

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
  if (!file || (name !== "push" && name !== "pull_request")) return [];
  try {
    const event = JSON.parse(readFileSync(file, "utf8"));
    const pr = name === "pull_request";
    const base = pr ? event.pull_request.base.sha : event.before;
    const head = pr ? event.pull_request.head.sha : event.after;
    const valid = (sha: unknown) => typeof sha === "string" && /^(?!0{40}$)[0-9a-f]{40}$/.test(sha);
    if (!valid(base) || !valid(head) || event.forced) return [];

    // Compare the entire PR from its merge base, or every commit in this push.
    // Treat moves as delete + add so both the old and new owners get checked.
    const range = pr ? `${base}...${head}` : `${base}..${head}`;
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

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const checks = selectChecks(changedFiles());
  const outputs = Object.entries(checks)
    .map(([key, value]) => `${key}=${value}\n`)
    .join("");
  process.stdout.write(outputs);
  const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env;
  if (output) appendFileSync(output, outputs);
  if (summary) {
    const selected = all.filter((check) => checks[check]);
    const scope = checks.docs_only
      ? "Documentation only"
      : selected.length === all.length
        ? "Full CI"
        : "Incremental CI";
    appendFileSync(summary, `**${scope}**\n`);
  }
}
