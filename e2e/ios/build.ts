import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { oncePerRun } from "../shared/run.ts";

const { MOBILEUSE_E2E_IOS_SETUP } = process.env;
const demoRoot = join(import.meta.dirname, "../../demos/ios");
const BUILD = join(import.meta.dirname, ".build");
export function output(command: string, ...args: string[]) {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: Infinity }).trim();
}
export function build(host: string, variant = "debug", startup = false) {
  const linked = variant === "debug",
    config = variant === "release" ? "release" : "debug";
  const scratch = join(BUILD, startup ? "startup" : linked ? "suite" : variant);
  const app = join(scratch, `${host}.app`),
    bundle = `io.github.mimichunterz.mobileuse.${host.toLowerCase()}`;
  function compile() {
    const sdk = output("xcrun", "--sdk", "iphonesimulator", "--show-sdk-path");
    const sources =
      (host === "Locate" || host === "LocateScene") && linked
        ? output(
            "python3",
            join(demoRoot, "../../sdk/ios/locate/prepare.py"),
            "--root",
            demoRoot,
            "--output",
            join(scratch, "sources"),
            ...[
              "Sources/Host/SwiftUISample.swift",
              "Sources/Host/SwiftUILayout.swift",
              "Sources/Host/Locate.swift",
              "Locate/Card.xib",
              "Locate/Main.storyboard",
            ].map((f) => join(demoRoot, f)),
          )
        : undefined;
    execFileSync(
      output("xcrun", "--find", "swift"),
      [
        "build",
        "--product",
        "Host",
        "-c",
        config,
        "--triple",
        "arm64-apple-ios15.0-simulator",
        "--sdk",
        sdk,
        "--scratch-path",
        scratch,
        "-Xcc",
        "-isysroot",
        "-Xcc",
        sdk,
        "-Xlinker",
        "-dead_strip",
        "-Xswiftc",
        "-Xclang-linker",
        "-Xswiftc",
        `-isysroot${sdk}`,
        ...(sources ? ["-Xswiftc", "-vfsoverlay", "-Xswiftc", join(sources, "overlay.json")] : []),
      ],
      {
        cwd: demoRoot,
        env: {
          ...process.env,
          MOBILEUSE_IOS_HOST: host.toUpperCase(),
          LINK_MOBILEUSE: String(+linked),
          CHECK_STARTUP: String(+startup),
        },
        stdio: "inherit",
      },
    );
    mkdirSync(app, { recursive: true });
    const executable = join(app, "Host");
    copyFileSync(join(scratch, config, "Host"), executable);
    if (sources && host === "Locate") {
      for (const [input, compiled] of [
        ["Main.storyboard", "Main.storyboardc"],
        ["Card.xib", "Card.nib"],
      ] as const)
        output(
          "xcrun",
          "ibtool",
          "--target-device",
          "iphone",
          "--minimum-deployment-target",
          "15.0",
          "--compile",
          join(app, compiled),
          join(sources, "Locate", input),
        );
    }
    if (host === "Demo")
      copyFileSync(join(demoRoot, "scenarios.json"), join(app, "scenarios.json"));
    const scene = ["Pages", "Geometry", "Occlusion", "Demo"].includes(host);
    const info = {
      CFBundleIdentifier: bundle,
      CFBundleExecutable: "Host",
      CFBundleName: host,
      CFBundlePackageType: "APPL",
      CFBundleVersion: "1",
      CFBundleShortVersionString: "1.0",
      MinimumOSVersion: "15.0",
      UILaunchScreen: {},
      UIApplicationSceneManifest:
        scene || host === "SwiftUI" || host === "LocateScene"
          ? { UIApplicationSupportsMultipleScenes: host === "Pages" }
          : undefined,
      UIDeviceFamily: scene ? [1, 2] : undefined,
      UISupportedInterfaceOrientations: scene
        ? ["Portrait", "PortraitUpsideDown", "LandscapeLeft", "LandscapeRight"].map(
            (x) => `UIInterfaceOrientation${x}`,
          )
        : undefined,
    };
    execFileSync("plutil", ["-convert", "binary1", "-o", join(app, "Info.plist"), "-"], {
      input: JSON.stringify(info),
    });
    output("codesign", "--force", "--sign", "-", app);
    const meta = output("xcrun", "vtool", "-show-build", executable);
    assert(meta.includes("platform IOSSIMULATOR") && meta.includes("minos 15.0"));
    const symbols = output("xcrun", "nm", executable);
    if (!startup) assert.doesNotMatch(symbols, /checkStartup|recordedRoots/);
    if (linked) assert(symbols.includes("+[MobileUseBootstrap load]"));
    else {
      assert(!symbols.includes("MobileUse"));
      assert(!readFileSync(executable).includes("SWIFTUI_VIEW_DEBUG"));
      assert(
        !output("xcrun", "otool", "-L", executable)
          .split("\n")
          .slice(1)
          .join("")
          .includes("MobileUse"),
      );
    }
  }
  oncePerRun([host, variant, startup].join("-"), compile, MOBILEUSE_E2E_IOS_SETUP);
  return { app, bundle };
}

// Only warm hosts guaranteed to run. Each test still requests its own build before installation.
export function prepareHosts(suites: ReadonlySet<string>) {
  if (["input", "geometry", "package", "reconnect"].some((suite) => suites.has(suite)))
    build("Geometry");
  if (suites.has("input")) build("LegacyGeometry");
  if (suites.has("occlusion")) build("Occlusion");
  if (suites.has("swipe") || suites.has("lifecycle")) build("Lifecycle");
  if (["eval", "session", "catalog", "swiftui-tap", "swipe"].some((suite) => suites.has(suite)))
    build("Demo");
  if (suites.has("logs")) build("Console", "control");
  // atos resolves UIKit creation sites through the last linked Host.o in this scratch directory.
  if (suites.has("locate")) build("LocateScene");
  if (suites.has("locate") || suites.has("identity")) build("Locate");
}
