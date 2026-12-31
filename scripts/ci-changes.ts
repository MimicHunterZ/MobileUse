import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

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

function isDocumentation(path: string) {
  return /^((AGENTS|GLOSSARY|README|README\.zh-CN)\.md|docs\/.+\.md|sdk\/(android|ios|flutter)\/README\.md)$/.test(
    path,
  );
}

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
    /^packages\/mobileuse-daemon\/src\/eval\/(binding|kotlin-jars|setup-android|toolchain)\.ts$/.test(
      path,
    ) ||
    /^scripts\/npm-(android|check|install|pack)\.ts$/.test(path) ||
    path === "packages/cli/src/skill.ts" ||
    /^packages\/cli\/src\/commands\/logs\/(client|pipe)\.ts$/.test(path) ||
    path === "packages/mobileuse-daemon/src/logs/handler.ts" ||
    path === "packages/mobileuse-daemon/src/discovery/device-directory.ts"
  )
    return ["tarball"];
  if (under("sdk/android/mobileuse-flutter")) return ["android", "flutter_android"];
  if (
    [
      "scripts/CheckKotlinRuntime.java",
      "scripts/flutter-android-repo.sh",
      "scripts/flutter-android-host.sh",
      "scripts/flutter-android-host.gradle.kts",
    ].includes(path) ||
    under("sdk/flutter/mobileuse_flutter/android")
  )
    return ["flutter_android"];
  if (
    under(
      "demos/android",
      "sdk/android/mobileuse-compose",
      "sdk/android/xml-locate-plugin",
      "sdk/android/central",
      "sdk/android/maven-test",
    ) ||
    path === "sdk/android/check-maven.py" ||
    /^sdk\/android\/[^/]+\/src\/test\//.test(path)
  )
    return ["android"];
  // Both native and Flutter hosts consume the SDK, core, transport and protocol artifacts.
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
  if (under("demos/ios")) return ["ios"];
  if (path === "scripts/test-indigo.sh") return ["darwin"];
  if (under("packages/mobileuse-daemon/native"))
    return /\/(MobileUse(?:Gesture|Touch)|build-touch)/.test(path) ? ["tarball"] : ["darwin"];
  if (
    path === "packages/mobileuse-daemon/src/discovery/simulator-processes.ts" ||
    /^packages\/mobileuse-daemon\/src\/(logs\/(ios|platform)|input\/(doubletap|simulator-input))/.test(
      path,
    )
  )
    return ["darwin"];
  if (
    under("packages/cli/src", "packages/mobileuse-daemon/src") &&
    !path.endsWith(".test.ts") &&
    /\/(bin|index|execute|call-daemon|daemon-client|daemon-bin|server|definitions\/(commands|environment|options|runtime|targets))\.ts$/.test(
      path,
    )
  )
    return ["tarball"];
  if (
    under(
      "packages/cli/src",
      "packages/mobileuse-daemon/src",
      "packages/cli/test",
      "packages/mobileuse-daemon/test",
    ) ||
    /^(scripts|packages)\/.*\.test\.ts$/.test(path) ||
    path === "scripts/release_test.py"
  )
    return [];
  return all;
}

export function selectChecks(paths: string[]) {
  const checks = new Set(paths.length ? paths.flatMap(affected) : all);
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

function workflowPlan(paths: string[]) {
  const checks = selectChecks(paths);
  const flutter = checks.dart || checks.flutter_android;
  const required = {
    changes: true,
    typescript: !checks.docs_only,
    android: checks.android,
    "android-maven": checks.android,
    ios: checks.ios,
    "android-artifacts": checks.android || flutter,
    flutter,
    "mac-host": checks.darwin || checks.tarball,
  };
  return { ...checks, required };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const preview = process.argv[2] === "--dry-run";
  const paths = preview ? process.argv.slice(3) : changedFiles();
  const plan = workflowPlan(paths);
  if (preview) {
    console.log(JSON.stringify(plan, null, 2));
    process.exit(0);
  }
  const outputs = Object.entries(plan)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}\n`)
    .join("");
  process.stdout.write(outputs);
  const { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary } = process.env;
  if (output) appendFileSync(output, outputs);
  if (summary) {
    const scope = plan.docs_only
      ? "Documentation only"
      : all.every((check) => plan[check])
        ? "Full CI"
        : "Incremental CI";
    const selected = Object.entries(plan.required)
      .filter(([, run]) => run)
      .map(([name]) => name);
    appendFileSync(summary, `**${scope}**\n\nSelected jobs: ${selected.join(", ")}\n`);
  }
}
