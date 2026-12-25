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
  for (const path of [...files, schema, "VERSION"]) {
    mkdirSync(dirname(resolve(cwd, path)), { recursive: true });
    copyFileSync(resolve(root, path), resolve(cwd, path));
  }
  return cwd;
}

test("version:sync refreshes generated Skill metadata and checksum", { timeout: 30_000 }, () => {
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
  writeFileSync(resolve(cwd, "VERSION"), "31.2.3-rc.2\n");
  for (const script of ["version:sync", "skills:check"]) {
    execFileSync(process.execPath, ["--run", script], { cwd, stdio: "pipe" });
  }
  expect(readFileSync(resolve(cwd, ".agents/skills/mobileuse/SKILL.md"), "utf8")).toContain(
    'version: "31.2.3-rc.2"',
  );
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
