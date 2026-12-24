import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { expect } from "vitest";
import { ROOT } from "../shared/cli.ts";
import { oncePerRun, runEnv, selectedDevice } from "../shared/run.ts";
import { iosProject, linkage, pm } from "./ios-project.ts";
export const ios = runEnv.MUSE_E2E_PLATFORM === "ios";
export const via = ios ? "indigo" : "adb";
export { linkage, pm };

const pods = pm === "cocoapods";
export const app = ios
  ? `dev.mobileuse.iosSnapshotDemo${pods ? "Cocoapods" : ""}`
  : "dev.mobileuse.snapshot_demo";
const buildDir = join(import.meta.dirname, "build");
export const projectDir = ios ? iosProject() : join(buildDir, "snapshot_demo");
const binary = ios
  ? join(projectDir, "build/ios/iphonesimulator/Runner.app")
  : join(projectDir, "build/app/outputs/flutter-apk/app-debug.apk");
export const output = (cmd: string, ...args: string[]) =>
  execFileSync(cmd, args, { encoding: "utf8", maxBuffer: Infinity }).trim();
export const shell = (...args: string[]) => output("adb", "-s", selectedDevice(), "shell", ...args);
export const api = () => Number(shell("getprop", "ro.build.version.sdk"));
export const simctl = (...args: string[]) => output("xcrun", "simctl", ...args);
function checkPods() {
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
    const { MUSE_SKIP_FLUTTER_IOS_BUILD } = process.env;
    if (!(ios && MUSE_SKIP_FLUTTER_IOS_BUILD === "1" && existsSync(binary)))
      execFileSync("bash", [join(ROOT, "demos/flutter", ios ? "build-ios.sh" : "build.sh")], {
        stdio: "inherit",
      });
    if (ios && pods) checkPods();
  });
}

export function install() {
  oncePerRun("flutter-installed", () => {
    const device = selectedDevice();
    build();
    if (ios) simctl("install", device, binary);
    else output("adb", "-s", device, "install", "-r", binary);
  });
}
