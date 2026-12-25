import { globSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const release = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:beta|rc)\.(?:0|[1-9]\d*))?$/;

// Each pattern captures only the release value. Wire protocol integers are independent.
const manifest = /^ {2}"version":\s*"([^"]*)"/dgm;
export function releaseVersions(root: string, mode: "--check" | "--sync") {
  const targets: Record<string, RegExp> = {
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
  };

  const version = readFileSync(resolve(root, "VERSION"), "utf8").trim();
  if (!release.test(version)) throw new Error("VERSION must be X.Y.Z, X.Y.Z-beta.N or X.Y.Z-rc.N");

  const changes = new Map<string, string>();
  const drift: string[] = [];
  for (const [path, pattern] of Object.entries(targets)) {
    const source = readFileSync(resolve(root, path), "utf8");
    const matches = [...source.matchAll(pattern)];
    const current = matches[0]?.[1];
    const range = matches[0]?.indices?.[1];
    if (matches.length !== 1 || !current || !range) {
      throw new Error(`${path}: expected exactly one version declaration`);
    }
    if (current !== version) {
      drift.push(`${path}: ${current} -> ${version}`);
      changes.set(path, source.slice(0, range[0]) + version + source.slice(range[1]));
    }
  }

  if (mode === "--sync") {
    for (const [path, content] of changes) writeFileSync(resolve(root, path), content);
  }
  return drift;
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const mode = process.argv[2];
  if (mode !== "--sync" && mode !== "--check") throw new Error("Expected --sync or --check");
  const drift = releaseVersions(resolve(import.meta.dirname, ".."), mode);
  for (const message of drift) console.error(message);
  if (mode === "--check" && drift.length) {
    console.error("Run pnpm run version:sync to update release versions");
    process.exitCode = 1;
  }
}
