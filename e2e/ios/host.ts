import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { MobileUse } from "../shared/cli.ts";

import { oncePerRun, prepareOnce, runDirectory, selectedDevice } from "../shared/run.ts";
import { measure, startPhase } from "../shared/timing.ts";
export const device = selectedDevice();
const demoRoot = join(import.meta.dirname, "../../demos/ios");
const BUILD = join(import.meta.dirname, ".build");
export function output(command: string, ...args: string[]) {
  return execFileSync(command, args, { encoding: "utf8", maxBuffer: Infinity }).trim();
}
export function sim(...args: string[]) {
  return output("xcrun", "simctl", ...args);
}
export function dataFile(device: string, bundle: string, name: string) {
  return join(sim("get_app_container", device, bundle, "data"), "tmp", name);
}
export function build(host: string, variant = "debug", startup = false) {
  const linked = variant === "debug",
    config = variant === "release" ? "release" : "debug";
  const scratch = join(BUILD, startup ? "startup" : linked ? "suite" : variant);
  const app = join(scratch, `${host}.app`),
    bundle = `io.github.mimichunterz.mobileuse.${host.toLowerCase()}`;
  const { MOBILEUSE_E2E_IOS_BUILDS: builds = runDirectory() } = process.env;
  prepareOnce(builds, [host, variant, startup].join("-"), () => {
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
  });
  return { app, bundle };
}
export function install(device: string, host: string) {
  const product = build(host);
  oncePerRun(`install-${device}-${host}`, () => sim("install", device, product.app));
  return product;
}
export function launch(device: string, bundle: string, args: string[], mask?: number) {
  const env = { ...process.env, SIMCTL_CHILD_SWIFTUI_VIEW_DEBUG: mask?.toString() };
  const result = measure(runDirectory(), `launch ${bundle}`, () =>
    execFileSync(
      "xcrun",
      ["simctl", "launch", "--terminate-running-process", device, bundle, ...args],
      { env, encoding: "utf8" },
    ).trim(),
  );
  const [id, pid] = result.split(": ");
  assert.equal(id, bundle);
  assert(Number(pid) > 0);
  return Number(pid);
}
export interface AppEntry {
  target: string;
  deviceId: string;
  appId: string;
  name: string;
  version: string;
  pid: number;
  platform: string;
  foreground: boolean;
  modules: string[];
}

export async function waitApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: number,
  foreground?: boolean,
): Promise<AppEntry>;
export async function waitApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: null,
  foreground?: boolean,
): Promise<undefined>;
export async function waitApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: number | null,
  foreground = true,
): Promise<AppEntry | undefined> {
  const finished = startPhase(runDirectory(), pid === null ? "wait for exit" : "wait for app");
  try {
    const entry = await discoverApp(mobileuse, device, bundle, pid, foreground);
    finished(true);
    return entry;
  } catch (error) {
    finished(false);
    throw error;
  }
}
async function discoverApp(
  mobileuse: MobileUse,
  device: string,
  bundle: string,
  pid: number | null,
  foreground: boolean,
) {
  const { CI138_TRACE: trace } = process.env;
  function observed(source: string, data: object) {
    if (trace)
      appendFileSync(
        trace,
        `${JSON.stringify({ source, at: Date.now(), pid, foreground, ...data })}\n`,
      );
  }
  for (const deadline = Date.now() + 60000; ; ) {
    const from = Date.now();
    observed("apps-start", { deadline });
    const result = mobileuse.raw("apps", "-d", device, "--timeout", "30s");
    let alive = false;
    if (pid) {
      try {
        process.kill(pid, 0);
        alive = true;
      } catch {}
    }
    observed("apps-result", {
      alive,
      ms: Date.now() - from,
      status: result.code,
      body: result.stdout,
    });
    let apps: AppEntry[] = [];
    if (result.code === 0) {
      const body = JSON.parse(result.stdout) as { ok: boolean; data: { apps: AppEntry[] } };
      assert.equal(body.ok, true, result.stdout);
      apps = body.data.apps.filter((a) => a.appId === bundle);
      if (pid === null && !apps.length) return;
      if (pid !== null && apps.length) {
        assert.equal(apps.length, 1);
        const [app] = apps;
        assert(app);
        assert.equal(app.pid, pid);
        assert.equal(app.deviceId, device);
        assert.equal(app.platform, "ios");
        assert.equal(app.target, `${device}/${bundle}`);
        if (app.foreground === foreground) return app;
      }
    } else {
      const body =
        result.code === 7
          ? (JSON.parse(result.stdout) as { error?: { code?: string } })
          : undefined;
      if (body?.error?.code !== "TIMEOUT") {
        throw new Error(
          `mobileuse apps -d ${device} exited ${result.code}, expected 0\n${result.stderr}\n${result.stdout}`,
        );
      }
    }
    assert(
      Date.now() < deadline,
      JSON.stringify({ device, bundle, pid, foreground, apps, code: result.code }),
    );
    await sleep(250);
  }
}
