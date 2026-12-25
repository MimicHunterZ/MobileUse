import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { ROOT } from "../shared/cli.ts";
import { oncePerRun, runEnv, selectedDevice } from "../shared/run.ts";
import { iosProject, linkage, pm } from "./ios-project.ts";
export const ios = runEnv.MOBILEUSE_E2E_PLATFORM === "ios";
export const via = ios ? "indigo" : "adb";
export { linkage, pm };

const pods = pm === "cocoapods";
export const app = ios
  ? `dev.mobileuse.iosSnapshotDemo${pods ? "Cocoapods" : ""}`
  : "dev.mobileuse.snapshot_demo";
const buildDir = join(import.meta.dirname, "build");
let resolvedProjectDir: string | undefined;
export function projectDir() {
  // Test collection must not require the Flutter SDK.
  resolvedProjectDir ??= ios ? iosProject() : join(buildDir, "snapshot_demo");
  return resolvedProjectDir;
}
function binaryPath() {
  return join(
    projectDir(),
    ios ? "build/ios/iphonesimulator/Runner.app" : "build/app/outputs/flutter-apk/app-debug.apk",
  );
}
export const output = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { encoding: "utf8", maxBuffer: Infinity }).trim();
export const shell = (...args: string[]) => output("adb", "-s", selectedDevice(), "shell", ...args);
export const api = () => Number(shell("getprop", "ro.build.version.sdk"));
export const simctl = (...args: string[]) => output("xcrun", "simctl", ...args);
function checkPods(binary: string) {
  const binaries = [join(binary, "Runner"), join(binary, "Runner.debug.dylib")].filter((f) =>
    existsSync(f),
  );
  const linked = output("xcrun", "otool", "-L", ...binaries).includes(
    "mobileuse_flutter.framework/mobileuse_flutter",
  );
  expect(linked).toBe(linkage === "dynamic");
  const framework = join(binary, "Frameworks/mobileuse_flutter.framework");
  expect(existsSync(framework)).toBe(linked);
  const symbols = output(
    "xcrun",
    "nm",
    "-gU",
    ...(linked ? [join(framework, "mobileuse_flutter")] : binaries),
  ).split("\n");
  for (const name of ["PodsDummy_mobileuse_flutter", "MobileUsePlugin"])
    expect(symbols.some((line) => line.endsWith(` _OBJC_CLASS_$_${name}`))).toBe(true);
}

export function build() {
  oncePerRun("flutter-built", () => {
    const binary = binaryPath();
    const { MOBILEUSE_SKIP_FLUTTER_IOS_BUILD } = process.env;
    if (!(ios && MOBILEUSE_SKIP_FLUTTER_IOS_BUILD === "1" && existsSync(binary)))
      execFileSync("bash", [join(ROOT, "demos/flutter", ios ? "build-ios.sh" : "build.sh")], {
        stdio: "inherit",
      });
    if (ios && pods) checkPods(binary);
  });
}

export function install() {
  oncePerRun("flutter-installed", () => {
    const device = selectedDevice();
    build();
    const binary = binaryPath();
    if (ios) simctl("install", device, binary);
    else output("adb", "-s", device, "install", "-r", binary);
  });
}
