// node e2e/flutter/git-release.ts <git-url> <commit-sha> [version-tag] [android|spm|dynamic|static ...]
// Run once per supported Flutter SDK. No simulator, signing identity or repository-local host.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { checkApk, checkIos } from "./release.ts";

const [, , url, sha, ...args] = process.argv;
assert(url && sha && /^[a-f0-9]{40}$/.test(sha), "Expected Git URL and full commit SHA");
const ref = args[0]?.match(/^v?\d+\.\d+\.\d+$/) ? args.shift() : sha;
const variants = ["android", "spm", "dynamic", "static"];
const path = "sdk/flutter/mobileuse_flutter";
const root = realpathSync(mkdtempSync(join(tmpdir(), "flutter-git-")));
const cache = join(root, "pub");
Object.assign(process.env, { PUB_CACHE: cache });
let checkout: string | undefined;

function host(variant: string) {
  assert(variants.includes(variant), `Unknown variant: ${variant}`);
  const android = variant === "android";
  const app = join(root, variant, "snapshot_demo");
  const flutter = (...command: string[]) =>
    execFileSync("flutter", command, {
      cwd: command[0] === "create" ? root : app,
      stdio: "inherit",
    });
  const edit = (file: string, transform: (s: string) => string) =>
    writeFileSync(join(app, file), transform(readFileSync(join(app, file), "utf8")));
  flutter(
    "create",
    "--no-pub",
    "--empty",
    "--org",
    "dev.mobileuse",
    "--platforms",
    android ? "android" : "ios",
    app,
  );
  if (android) {
    edit("android/app/build.gradle.kts", (s) =>
      s.replace("minSdk = flutter.minSdkVersion", "minSdk = 24"),
    );
  } else {
    edit("ios/Runner.xcodeproj/project.pbxproj", (s) =>
      s.replace(/IPHONEOS_DEPLOYMENT_TARGET = 1[0-4]\.\d+;/g, "IPHONEOS_DEPLOYMENT_TARGET = 15.0;"),
    );
    edit("pubspec.yaml", (s) =>
      s.replace(
        /^flutter:$/m,
        `flutter:\n  config:\n    enable-swift-package-manager: ${variant === "spm"}`,
      ),
    );
  }
  flutter(
    "pub",
    "add",
    "--dev",
    "mobileuse_flutter",
    `--git-url=${url}`,
    `--git-ref=${ref}`,
    `--git-path=${path}`,
  );
  const config = JSON.parse(readFileSync(join(app, ".dart_tool/package_config.json"), "utf8"));
  const plugin = config.packages.find((p: { name: string }) => p.name === "mobileuse_flutter");
  const directory = realpathSync(fileURLToPath(plugin.rootUri));
  checkout ??= realpathSync(join(directory, "../../.."));
  assert(checkout.startsWith(`${join(cache, "git")}/`));
  assert.equal(directory, join(checkout, path));
  const git = (...command: string[]) =>
    execFileSync("git", command, { cwd: checkout, encoding: "utf8" }).trim();
  assert.equal(git("rev-parse", "HEAD"), sha);
  for (const file of git("ls-files", "sdk/ios/Sources")
    .split("\n")
    .filter((f) => /\.(swift|m|h)$/.test(f))) {
    assert.equal(
      realpathSync(join(directory, "ios/Native", file.slice("sdk/ios/Sources/".length))),
      join(checkout, file),
    );
  }
  if (variant === "static") {
    flutter("build", "ios", "--config-only", "--debug", "--simulator");
    edit("ios/Podfile", (s) => s.replace("use_frameworks!", "use_frameworks! :linkage => :static"));
  }
  for (const mode of ["debug", "release", "debug"] as const) {
    const target = android
      ? ["apk", "--target-platform=android-arm64"]
      : ["ios", mode === "debug" ? "--simulator" : "--no-codesign"];
    const size =
      mode === "debug" ? [] : ["--analyze-size", `--code-size-directory=${app}/build/release-size`];
    flutter("build", ...target, `--${mode}`, ...size);
    const lock = parse(readFileSync(join(app, "pubspec.lock"), "utf8")).packages.mobileuse_flutter;
    assert.equal(lock.dependency, "direct dev");
    assert.equal(lock.source, "git");
    assert.deepEqual(lock.description, { path, url, ref, "resolved-ref": sha });
    const dart = readFileSync(
      join(app, ".dart_tool/flutter_build/dart_plugin_registrant.dart"),
      "utf8",
    );
    if (mode === "debug") {
      assert(dart.includes("package:mobileuse_flutter/mobileuse_flutter.dart"));
      assert.match(dart, /\bMobileUseFlutter\.registerWith\(\)/);
    }
    if (android) {
      const registration = readFileSync(
        join(app, "android/app/src/main/java/io/flutter/plugins/GeneratedPluginRegistrant.java"),
        "utf8",
      );
      assert.equal(registration.includes("mobileuse.flutter.MobileUsePlugin()"), mode === "debug");
      checkApk(app, mode);
    } else {
      const spm = variant === "spm";
      const link = spm ? "Flutter/ephemeral/Packages/.packages" : ".symlinks/plugins";
      assert.equal(
        realpathSync(join(app, "ios", link, "mobileuse_flutter")),
        spm ? join(directory, "ios/mobileuse_flutter") : directory,
      );
      checkIos(app, mode, variant);
    }
    assert.equal(git("status", "--porcelain", "--ignored"), "", "Pub Git checkout modified");
    console.log(`PASS ${variant} ${mode} ${ref} ${sha}`);
  }
}

try {
  execFileSync("flutter", ["--version"], { stdio: "inherit" });
  for (const variant of args.length ? args : variants) host(variant);
} finally {
  rmSync(root, { recursive: true, force: true });
}
