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
      "e2e/README.md",
      "e2e/distribution/README.md",
    ]),
  ).toEqual(["docs_only"]);
});

test.each<[string, string[]]>([
  ["sdk/android/mobileuse-compose/src/ComposeProvider.kt", ["android"]],
  ["sdk/android/xml-locate-plugin/build.gradle", ["android"]],
  ["sdk/android/central/bundle.py", ["android"]],
  ["demos/android/build.gradle.kts", ["android"]],
  ["e2e/android/locate-apk.e2e.ts", []],
  ["sdk/android/mobileuse-core/src/RpcRouter.kt", ["android", "flutter_android"]],
  ["sdk/android/settings.gradle.kts", ["android", "flutter_android"]],
  ["sdk/android/mobileuse-flutter/src/Bridge.kt", ["flutter_android"]],
  ["sdk/flutter/mobileuse_flutter/android/build.gradle.kts", ["flutter_android"]],
  ["sdk/flutter/mobileuse_flutter/lib/src/eval_bridge.dart", ["dart"]],
  ["sdk/flutter/ui_packages_test/test/snapshot_test.dart", ["dart"]],
  ["sdk/flutter/mobileuse_flutter/ios/Native/MobileUse/MobileUse.swift", ["ios", "ios_bridge"]],
  ["sdk/ios/Sources/MobileUseCore/NodeRegistry.swift", ["ios", "ios_bridge", "tarball"]],
  ["sdk/ios/Tests/MobileUseCoreTests/Case.swift", ["ios"]],
  ["Package.swift", ["ios", "ios_bridge", "tarball"]],
  ["e2e/ios/package.e2e.ts", ["tarball"]],
  ["packages/cli/src/bin.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/server.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/discovery/shared-task.ts", ["tarball"]],
  ["packages/mobileuse-daemon/src/input/input-display.ts", ["tarball"]],
  ["scripts/ci-changes.ts", []],
  ["scripts/ci-matrix.test.ts", []],
  ["scripts/protocol-compile-probes/check.py", ["ios", "ios_bridge", "dart", "flutter_android"]],
  ["packages/cli/skill/SKILL.md", ["tarball"]],
  ["packages/cli/src/argv.ts", []],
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
  expect(enabled(paths)).toEqual(["android", "ios", "ios_bridge", "flutter_android", "tarball"]);
  expect(enabled([])).toEqual(full);
  for (const file of [
    "VERSION",
    "CHANGELOG.md",
    "protocol/schema/ui.ts",
    "protocol/codegen/targets.ts",
    "packages/protocol/src/index.ts",
    "pnpm-lock.yaml",
    ".github/workflows/ci.yml",
    "scripts/ci-device.ts",
    "docs/build.sh",
    "new/tool.md",
  ]) {
    expect(enabled(["docs/cli.md", file]), file).toEqual(full);
  }
});

test("the required status covers every CI job, including new platform checks", () => {
  const file = new URL("../.github/workflows/ci.yml", import.meta.url);
  const { result, ...checks } = parse(readFileSync(file, "utf8")).jobs;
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
  function select(name: string, event: object, release = false) {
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
        CI_RELEASE: String(release),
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
    const data: { gate?: { required: { changes: boolean } } } = Object.fromEntries(
      lines.slice(hostLines.length).map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), JSON.parse(line.slice(i + 1))];
      }),
    );
    expect(Object.keys(data)).toEqual(["gate", "mac", "installed", "apk"]);
    expect(data.gate?.required.changes).toBe(true);
    const scope = selected.includes("docs_only")
      ? "Documentation only"
      : selected.length === full.length
        ? "Full CI"
        : "Incremental CI";
    const report = readFileSync(summary, "utf8");
    expect(report).toContain(scope);
    expect(report).toContain("Required E2E jobs");
    expect(report.includes("Release regression")).toBe(release);
    if (release) {
      expect(report).toContain("flutter-apk");
      expect(report).toContain("ios-18-5-eval");
      expect(report).toContain("flutter --suite eval --platform android");
      expect(report).toContain("ios --suite isolation");
    }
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
  expect(select("push", { before, after: head }, true)).toEqual(full);
  expect(select("workflow_dispatch", {})).toEqual(full);
  expect(select("workflow_dispatch", {}, true)).toEqual(full);

  git("switch", "-q", "main");
  const base = commit("sdk/ios/Tests/Case.swift");
  expect(pullRequest(base, head)).toEqual(["android"]);

  git("switch", "-q", "topic");
  renameSync(join(cwd, android), join(cwd, "docs/moved.md"));
  const moved = commit("docs/another.md");
  expect(pullRequest(head, moved)).toEqual(["android"]);
  expect(pullRequest("0".repeat(40), head)).toEqual(full);
  expect(pullRequest("1".repeat(40), head)).toEqual(full);
  expect(select("pull_request", {})).toEqual(full);
});
