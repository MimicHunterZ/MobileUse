import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, resolve } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { releaseVersions } from "./version.ts";

const root = resolve(import.meta.dirname, "..");
const schema = "protocol/schema/common.ts";
const podspec = "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter.podspec";
const guides = [
  "README.md",
  "README.zh-CN.md",
  "sdk/android/README.md",
  "sdk/ios/README.md",
  "sdk/flutter/README.md",
];
const files = [
  "package.json",
  "protocol/package.json",
  ...globSync("packages/*/package.json", { cwd: root }),
  "packages/cli/src/version.ts",
  "packages/mobileuse-daemon/src/client.ts",
  "sdk/android/build.gradle.kts",
  "sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/MobileUseInitializer.kt",
  "MobileUse.podspec",
  "sdk/ios/Sources/MobileUse/MobileUse.swift",
  "sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m",
  "sdk/flutter/mobileuse_flutter/pubspec.yaml",
  podspec,
];

function workspace() {
  const cwd = mkdtempSync(resolve(tmpdir(), "mobileuse-version-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of [...files, ...guides, schema, "VERSION"]) {
    mkdirSync(dirname(resolve(cwd, path)), { recursive: true });
    copyFileSync(resolve(root, path), resolve(cwd, path));
  }
  return cwd;
}

test("version:set and version:sync refresh the release and generated Skill", {
  timeout: 30_000,
}, () => {
  const cwd = workspace();
  for (const path of [
    "scripts",
    "packages/cli/src",
    "packages/cli/skill",
    "packages/mobileuse-daemon/src/duration-units.ts",
    "packages/rpc/src/limits.ts",
    "protocol/schema",
    ".agents/skills/mobileuse",
  ]) {
    cpSync(resolve(root, path), resolve(cwd, path), { recursive: true });
  }
  for (const path of ["node_modules", "protocol/node_modules"]) {
    symlinkSync(resolve(root, path), resolve(cwd, path), "dir");
  }
  const run = (...args: string[]) =>
    execFileSync(process.execPath, ["--run", ...args], { cwd, stdio: "pipe" });
  const read = (path: string) => readFileSync(resolve(cwd, path), "utf8");
  const original = read("VERSION");
  for (const args of [[], ["v31.2.3"], ["31.2.3", "extra"]]) {
    expect(() => run("version:set", "--", ...args)).toThrow();
    expect(read("VERSION")).toBe(original);
  }
  run("version:set", "--", "31.2.3-rc.2");
  expect(read("VERSION")).toBe("31.2.3-rc.2\n");
  expect(read(".agents/skills/mobileuse/SKILL.md")).toContain('version: "31.2.3-rc.2"');
  expect(read("README.md")).toContain("npm-v31.2.3--rc.2-CB3837");
  expect(read("sdk/flutter/README.md")).toContain("ref: v31.2.3-rc.2");
  run("version:check");
  writeFileSync(resolve(cwd, "VERSION"), "31.2.3\n");
  run("version:sync");
  run("skills:check");
  expect(read(".agents/skills/mobileuse/SKILL.md")).toContain('version: "31.2.3"');
  expect(read("README.md")).toContain("npm-v31.2.3-CB3837");
});

test("sync updates every install example and preserves unrelated versions", () => {
  const cwd = workspace();
  const read = (path: string) => readFileSync(resolve(cwd, path), "utf8");
  const previous = read("VERSION").trim();
  const note = `\nHistory: ${previous}. Third-party dependency: ${previous}.\n`;
  const before = new Map(guides.map((path) => [path, read(path)]));
  for (const path of guides) writeFileSync(resolve(cwd, path), read(path) + note);
  releaseVersions(cwd, "--sync", "31.2.3");
  for (const [path, source] of before) {
    const expected = source
      .replaceAll(previous, "31.2.3")
      .replace(`npm-v${previous.replace("-", "--")}-CB3837`, "npm-v31.2.3-CB3837");
    expect(read(path)).toBe(expected + note);
  }
  expect(releaseVersions(cwd, "--check")).toEqual([]);
});

test("detects a stale prompt and rejects missing or duplicate examples before writing", () => {
  const cwd = workspace();
  const path = resolve(cwd, "README.zh-CN.md");
  const read = (name: string) => readFileSync(resolve(cwd, name), "utf8");
  const version = read("VERSION");
  const original = read(path);
  const prompt = `  npm install -g @mimichunterz/mobileuse@${version.trim()}`;
  const stale = original.replace(prompt, "  npm install -g @mimichunterz/mobileuse@9.8.7");
  writeFileSync(path, stale);
  const line = original.slice(0, original.indexOf(prompt)).split("\n").length;
  expect(releaseVersions(cwd, "--check")).toEqual([
    `README.zh-CN.md:${line}: 9.8.7 -> ${version.trim()}`,
  ]);
  expect(read(path)).toBe(stale);
  const pkg = read("package.json");
  for (const replacement of ["", `${prompt}\n${prompt}`]) {
    writeFileSync(path, original.replace(prompt, replacement));
    expect(() => releaseVersions(cwd, "--sync", "31.2.3")).toThrow("README.zh-CN.md");
    expect(read("VERSION")).toBe(version);
    expect(read("package.json")).toBe(pkg);
  }
});

test("release bumps locate all drift without changing the protocol integer", () => {
  const cwd = workspace();
  const read = (path: string) => readFileSync(resolve(cwd, path), "utf8");
  const write = (path: string, value: string) => writeFileSync(resolve(cwd, path), value);
  const originalSchema = read(schema);
  const run = (mode: "--check" | "--sync") => releaseVersions(cwd, mode);
  expect(run("--check")).toEqual([]);
  for (const next of ["31.2.3-beta.1", "31.2.3-rc.2", "31.2.3"]) {
    const previous = read("VERSION").trim();
    const before = files.map(read);
    write("VERSION", `${next}\n`);
    const check = run("--check");
    for (const path of files) expect(check).toContain(`${path}: ${previous} -> ${next}`);
    expect(files.map(read)).toEqual(before);
    expect(run("--sync")).toEqual(check);
    expect(files.map(read)).toEqual(before.map((source) => source.replace(previous, next)));
    expect(read(schema)).toBe(originalSchema);
    expect(run("--check")).toEqual([]);
  }

  write("VERSION", "31.2.4-rc.01");
  expect(() => run("--sync")).toThrow("VERSION");
  write("VERSION", "31.2.4");
  const valid = read(podspec);
  for (const broken of ["", valid + valid]) {
    write(podspec, broken);
    expect(() => run("--sync")).toThrow(podspec);
    expect(JSON.parse(read("package.json")).version).toBe("31.2.3");
  }
});
