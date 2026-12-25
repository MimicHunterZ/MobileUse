import { execFileSync } from "node:child_process";
import { globSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:beta|rc)\.(?:0|[1-9]\d*))?$/;

// Each pattern captures only the release value. Wire protocol integers are independent.
const manifest = /^ {2}"version":\s*"([^"]*)"/dgm;
const badge = /https:\/\/img\.shields\.io\/badge\/npm-v([^/?\s]+)-[\w]+\?/dg;
const readme = [
  badge,
  /^npm install -g @mimichunterz\/mobileuse@(\S+)$/dgm,
  /^ +npm install -g @mimichunterz\/mobileuse@(\S+)$/dgm,
];

export function releaseVersions(root: string, mode: "--check" | "--sync", requested?: string) {
  const targets: Record<string, RegExp | RegExp[]> = {
    "package.json": manifest,
    "protocol/package.json": manifest,
    ...Object.fromEntries(
      globSync("packages/*/package.json", { cwd: root }).map((path) => [path, manifest]),
    ),
    "packages/cli/src/version.ts": /^export const CLI_VERSION = "([^"]*)";/dgm,
    "packages/mobileuse-daemon/src/client.ts":
      /^export const MOBILEUSE_DAEMON_VERSION = "([^"]*)";/dgm,
    "sdk/android/build.gradle.kts": /^ +version = "([^"]*)"/dgm,
    "sdk/android/mobileuse-sdk/src/main/kotlin/io/github/mimichunterz/mobileuse/sdk/MobileUseInitializer.kt":
      /^ +const val SDK_VERSION: String = "([^"]*)"/dgm,
    "MobileUse.podspec": /^ +s\.version += '([^']*)'/dgm,
    "sdk/ios/Sources/MobileUse/MobileUse.swift": /^ +public static let version = "([^"]*)"/dgm,
    "sdk/ios/Sources/MobileUseRuntime/MobileUseRuntime.m":
      /^NSString \*const MobileUseRuntimeVersion = @"([^"]*)";/dgm,
    "sdk/flutter/mobileuse_flutter/pubspec.yaml": /^version: (\S+)/dgm,
    "sdk/flutter/mobileuse_flutter/ios/mobileuse_flutter.podspec": /^ +s\.version += '([^']*)'/dgm,
    "README.md": readme,
    "README.zh-CN.md": readme,
    "sdk/android/README.md": [
      /"io\.github\.mimichunterz:mobileuse-sdk:([^"\s]+)"/dg,
      /"io\.github\.mimichunterz:mobileuse-compose:([^"\s]+)"/dg,
      /id\("io\.github\.mimichunterz\.mobileuse\.xml-locate"\) version "([^"\s]+)"/dg,
    ],
    "sdk/ios/README.md": [/\*\*Exact Version (\S+?)\*\*/dg, /:tag => 'v([^'\s]+)'/dg],
    "sdk/flutter/README.md": /^ +ref: v(\S+)$/dgm,
  };

  const previous = readFileSync(resolve(root, "VERSION"), "utf8").trim();
  const version = requested ?? previous;
  if (!release.test(version)) throw new Error("VERSION must be X.Y.Z, X.Y.Z-beta.N or X.Y.Z-rc.N");

  const changes = new Map<string, string>();
  const drift: string[] = [];
  if (previous !== version) {
    changes.set("VERSION", `${version}\n`);
  }
  for (const [path, patterns] of Object.entries(targets)) {
    const source = readFileSync(resolve(root, path), "utf8");
    let updated = source;
    for (const pattern of Array.isArray(patterns) ? patterns : [patterns]) {
      const matches = [...updated.matchAll(pattern)];
      const current = matches[0]?.[1];
      const range = matches[0]?.indices?.[1];
      if (matches.length !== 1 || !current || !range) {
        throw new Error(`${path}: expected one version for ${pattern}, found ${matches.length}`);
      }
      // Shields uses a double dash for a literal hyphen in the badge text.
      const next = pattern === badge ? version.replace("-", "--") : version;
      if (current !== next) {
        const location = path.endsWith(".md")
          ? `${path}:${updated.slice(0, range[0]).split("\n").length}`
          : path;
        drift.push(`${location}: ${current} -> ${next}`);
        updated = updated.slice(0, range[0]) + next + updated.slice(range[1]);
      }
    }
    if (updated !== source) changes.set(path, updated);
  }

  if (mode === "--sync") {
    for (const [path, content] of changes) writeFileSync(resolve(root, path), content);
  }
  return drift;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const root = resolve(import.meta.dirname, "..");
  const [mode, ...args] = process.argv.slice(2);
  const set = mode === "--set" && args.length === 1;
  const useCurrent = (mode === "--sync" || mode === "--check") && args.length === 0;
  if (!set && !useCurrent) {
    throw new Error("Expected --set <version>, --sync or --check");
  }
  const drift = releaseVersions(root, mode === "--check" ? "--check" : "--sync", args[0]);
  for (const message of drift) console.error(message);
  if (mode !== "--check") {
    execFileSync(process.execPath, ["--run", "skills:generate"], { cwd: root, stdio: "inherit" });
    const remaining = releaseVersions(root, "--check");
    if (remaining.length) throw new Error(remaining.join("\n"));
    execFileSync(process.execPath, ["--run", "skills:check"], { cwd: root, stdio: "inherit" });
  }
  if (mode === "--check" && drift.length) {
    console.error("Run pnpm run version:sync to update release versions");
    process.exitCode = 1;
  }
}
