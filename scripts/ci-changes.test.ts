import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { parse } from "yaml";
import { selectChecks } from "./ci-changes.ts";

const full = ["android", "ios", "ios_bridge", "dart", "flutter_android", "darwin", "tarball"];

function enabled(paths: string[]) {
  return Object.entries(selectChecks(paths))
    .filter(([, value]) => value)
    .map(([key]) => key);
}

test("documentation stays on one Linux runner, including guides outside docs/", () => {
  expect(
    enabled([
      "AGENTS.md",
      "GLOSSARY.md",
      "docs/release.md",
      "docs/adr/example.md",
      "README.md",
      "README.zh-CN.md",
      "sdk/flutter/README.md",
    ]),
  ).toEqual(["docs_only"]);
});

test.each<[string, string[]]>([
  ["sdk/android/mobileuse-compose/src/ComposeProvider.kt", ["android"]],
  ["sdk/android/xml-locate-plugin/build.gradle", ["android"]],
  ["sdk/android/central/bundle.py", ["android"]],
  ["demos/android/build.gradle.kts", ["android"]],
  ["sdk/android/mobileuse-core/src/RpcRouter.kt", ["android", "flutter_android"]],
  ["sdk/android/settings.gradle.kts", ["android", "flutter_android"]],
  ["sdk/android/mobileuse-flutter/src/Bridge.kt", ["android", "flutter_android"]],
  ["scripts/flutter-android-repo.sh", ["flutter_android"]],
  ["scripts/flutter-android-host.gradle.kts", ["flutter_android"]],
  ["scripts/flutter-android-host.sh", ["flutter_android"]],
  ["sdk/flutter/mobileuse_flutter/android/build.gradle.kts", ["flutter_android"]],
  ["scripts/CheckKotlinRuntime.java", ["flutter_android"]],
  ["sdk/flutter/mobileuse_flutter/lib/src/eval_bridge.dart", ["dart"]],
  ["sdk/flutter/ui_packages_test/test/snapshot_test.dart", ["dart"]],
  ["sdk/flutter/mobileuse_flutter/ios/Native/MobileUse/MobileUse.swift", ["ios", "ios_bridge"]],
  ["sdk/ios/Sources/MobileUseCore/NodeRegistry.swift", ["ios", "ios_bridge"]],
  ["sdk/ios/Tests/MobileUseCoreTests/Case.swift", ["ios"]],
  ["Package.swift", ["ios", "ios_bridge"]],
  ["packages/cli/src/bin.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/server.ts", ["tarball"]],
  ["packages/cli/skill/SKILL.md", ["tarball"]],
  ["packages/cli/src/argv.ts", []],
  ["scripts/npm-android.ts", ["tarball"]],
  ["packages/mobileuse-daemon/native/build-touch.sh", ["tarball"]],
  ["packages/mobileuse-daemon/native/MobileUseGesture.java", ["tarball"]],
  ["packages/mobileuse-daemon/src/eval/binding.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/eval/setup-android.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/eval/kotlin-jars.ts", ["tarball"]],
  ["packages/cli/src/commands/logs/pipe.ts", ["tarball"]],
  ["packages/cli/src/commands/logs/client.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/logs/handler.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/discovery/device-directory.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/discovery/simulator-processes.ts", ["darwin"]],
  ["packages/mobileuse-daemon/src/logs/ios-console.ts", ["darwin"]],
  ["packages/mobileuse-daemon/src/input/app-input.ts", []],
  ["packages/mobileuse-daemon/src/snapshot/snapshot-stores.ts", []],
  ["packages/cli/src/log-pipe.test.ts", []],
  ["packages/mobileuse-daemon/src/logs/ios.test.ts", ["darwin"]],
  ["packages/mobileuse-daemon/src/input/doubletap.test.ts", ["darwin"]],
  ["sdk/android/mobileuse-core/src/test/kotlin/Ids.kt", ["android"]],
  ["sdk/ios/locate/prepare_test.py", []],
  ["scripts/release_test.py", []],
  [".agents/skills/mobileuse/references/eval.md", ["tarball"]],
])("selects affected checks for %s even alongside docs", (file, expected) => {
  expect(enabled(["README.md", file])).toEqual(expected);
});

test("mixed changes take the union, unknown and release inputs keep all checks", () => {
  const paths = ["sdk/android/mobileuse-core/src/File.kt", "sdk/ios/Sources/MobileUse/File.swift"];
  expect(enabled(paths)).toEqual(["android", "ios", "ios_bridge", "flutter_android"]);
  expect(
    enabled([
      "packages/cli/src/commands/logs/pipe.ts",
      "packages/mobileuse-daemon/src/discovery/simulator-processes.ts",
    ]),
  ).toEqual(["darwin", "tarball"]);
  expect(enabled([])).toEqual(full);
  for (const file of [
    "VERSION",
    "CHANGELOG.md",
    "protocol/schema/ui.ts",
    "protocol/codegen/targets.ts",
    "packages/protocol/src/index.ts",
    "pnpm-lock.yaml",
    ".github/workflows/ci.yml",
    "scripts/ci-changes.ts",
    "docs/build.sh",
    "new/tool.md",
  ]) {
    expect(enabled(["docs/cli.md", file]), file).toEqual(full);
  }
});

test("the required status covers every CI job, including new platform checks", () => {
  const file = new URL("../.github/workflows/ci.yml", import.meta.url);
  const { result, ...checks } = parse(readFileSync(file, "utf8")).jobs;
  expect(result.name, "Keep the status required by branch protection").toBe("CI result");
  expect(result.needs.toSorted()).toEqual(Object.keys(checks).sort());
});

test("only PRs select checks from the complete diff, including both sides of moves", () => {
  const root = mkdtempSync(join(tmpdir(), "mobileuse-ci-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "repo");
  mkdirSync(cwd);
  const git = (...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
  const commit = (path: string) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), path);
    git("add", "-A");
    git(
      "-c",
      "user.name=CI",
      "-c",
      "user.email=ci@example.org",
      "commit",
      "--no-gpg-sign",
      "-qm",
      "test",
    );
    return git("rev-parse", "HEAD");
  };
  function select(name: string, event: object) {
    const file = join(root, "event.json");
    const output = join(root, "output");
    const summary = join(root, "summary");
    writeFileSync(file, JSON.stringify(event));
    writeFileSync(output, "");
    writeFileSync(summary, "");
    execFileSync(process.execPath, [join(import.meta.dirname, "ci-changes.ts")], {
      cwd,
      env: {
        ...process.env,
        GITHUB_EVENT_NAME: name,
        GITHUB_EVENT_PATH: file,
        GITHUB_OUTPUT: output,
        GITHUB_STEP_SUMMARY: summary,
      },
      stdio: "pipe",
    });
    const lines = readFileSync(output, "utf8").trim().split("\n");
    const selected = lines
      .filter((line) => line.endsWith("=true"))
      .map((line) => line.split("=")[0]);
    const hostLines = lines.slice(0, 1 + full.length);
    expect(hostLines).toEqual(
      ["docs_only", ...full].map((key) => `${key}=${selected.includes(key)}`),
    );
    const data: { required?: Record<string, boolean> } = Object.fromEntries(
      lines.slice(hostLines.length).map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), JSON.parse(line.slice(i + 1))];
      }),
    );
    expect(Object.keys(data)).toEqual(["required"]);
    expect(data.required).toEqual({
      changes: true,
      typescript: !selected.includes("docs_only"),
      android: selected.includes("android"),
      "android-maven": selected.includes("android"),
      ios: selected.includes("ios"),
      "mac-host": selected.includes("darwin") || selected.includes("tarball"),
      "android-artifacts":
        selected.includes("android") ||
        selected.includes("dart") ||
        selected.includes("flutter_android"),
      flutter: selected.includes("dart") || selected.includes("flutter_android"),
    });
    const scope = selected.includes("docs_only")
      ? "Documentation only"
      : selected.length === full.length
        ? "Full CI"
        : "Incremental CI";
    const report = readFileSync(summary, "utf8");
    expect(report).toContain(scope);
    expect(report).toContain("Selected jobs: changes");
    return selected;
  }

  function pullRequest(base: string, head: string) {
    return select("pull_request", { pull_request: { base: { sha: base }, head: { sha: head } } });
  }

  git("init", "-q", "-b", "main");
  const before = commit("README.md");
  git("switch", "-q", "-c", "topic");
  const android = "sdk/android/mobileuse-compose/Node.kt";
  const first = commit(android);
  const head = commit("docs/guide.md");
  expect(pullRequest(first, head)).toEqual(["docs_only"]);
  expect(select("push", { before, after: head })).toEqual(full);
  expect(select("workflow_dispatch", {})).toEqual(full);

  git("switch", "-q", "main");
  const base = commit("sdk/ios/Tests/Case.swift");
  expect(pullRequest(base, head)).toEqual(["android"]);
  const flutterOnly = commit("sdk/flutter/mobileuse_flutter/lib/src/bridge.dart");
  expect(pullRequest(base, flutterOnly)).toEqual(["dart"]);
  const bridgeOnly = commit("scripts/flutter-android-repo.sh");
  expect(pullRequest(flutterOnly, bridgeOnly)).toEqual(["flutter_android"]);

  git("switch", "-q", "topic");
  renameSync(join(cwd, android), join(cwd, "docs/moved.md"));
  const moved = commit("docs/another.md");
  expect(pullRequest(head, moved)).toEqual(["android"]);
  expect(pullRequest("0".repeat(40), head)).toEqual(full);
  expect(pullRequest("1".repeat(40), head)).toEqual(full);
  expect(select("pull_request", {})).toEqual(full);
});
