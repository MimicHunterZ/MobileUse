import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { oncePerRun, runDirectory } from "../shared/run.ts";

const sdk = resolve(import.meta.dirname, "../../sdk/android");
const fixture = join(import.meta.dirname, "fixtures/locate");
export const locateDirectory = () => join(runDirectory(), "xml-locate");
export const apk = (kind: string) => join(locateDirectory(), `${kind}.apk`);

export function locateToolchain() {
  const { MOBILEUSE_E2E_GRADLE_9: gradle } = process.env;
  return gradle ? { gradle, agp: "9.4.0" } : { gradle: join(sdk, "gradlew"), agp: "8.11.1" };
}

function prepare(work: string, app: string) {
  const repo = join(work, "repo/dev/locate/legacy/1.0");
  const libs = join(app, "libs");
  mkdirSync(libs, { recursive: true });
  mkdirSync(repo, { recursive: true });
  copyFileSync(join(fixture, "settings.gradle"), join(work, "settings.gradle"));
  copyFileSync(join(sdk, "gradle.properties"), join(work, "gradle.properties"));
  const local = join(sdk, "local.properties");
  if (existsSync(local)) {
    const path = readFileSync(local, "utf8").match(/^sdk\.dir=.*$/m)?.[0];
    if (path) writeFileSync(join(work, "local.properties"), path);
  }
  cpSync(join(fixture, "src"), join(app, "src"), { recursive: true });
  copyFileSync(join(fixture, "build.gradle.kts"), join(app, "build.gradle.kts"));
  copyFileSync(join(fixture, "legacy.pom"), join(repo, "legacy-1.0.pom"));
  for (const [name, archive] of [
    ["legacy", join(repo, "legacy-1.0.aar")],
    ["other", join(libs, "other.aar")],
  ] as const) {
    execFileSync("zip", ["-qr", archive, "AndroidManifest.xml", "res"], {
      cwd: join(fixture, name),
    });
  }
  execFileSync(join(sdk, "gradlew"), ["-p", sdk, "-PmobileuseLocateFixture", "stageLocateSdk"], {
    stdio: "inherit",
  });
  cpSync(join(sdk, "build/locate-sdk"), libs, { recursive: true });
}

function build(archives: boolean) {
  const work = join(locateDirectory(), "project");
  const app = join(work, "locate-fixture");
  prepare(work, app);
  const { gradle, agp } = locateToolchain();
  function assemble(name: string, tagged: boolean, ...extra: string[]) {
    execFileSync(
      gradle,
      [
        "-p",
        work,
        `-Pagp=${agp}`,
        `-PmobileusePlugin=${sdk}/xml-locate-plugin`,
        "-Pandroid.enableJetifier=true",
        ...(tagged ? ["-PmobileuseLocateTagged"] : []),
        ":locate-fixture:assembleDebug",
        ...extra,
      ],
      { stdio: "inherit" },
    );
    copyFileSync(join(app, "build/outputs/apk/debug/locate-fixture-debug.apk"), apk(name));
  }
  assemble("baseline", false, ":locate-fixture:writeLocateToolchain");
  if (!archives) {
    assemble("tagged", true);
    return;
  }
  const res = join(app, "src/main/res");
  const before = join(res, "layout/before_rename.xml");
  const after = join(res, "layout/after_rename.xml");
  writeFileSync(
    before,
    `<!--${"x".repeat(5 * 1024 * 1024)}-->\n<View xmlns:android="http://schemas.android.com/apk/res/android" android:layout_width="1dp" android:layout_height="1dp" />\n`,
  );
  assemble("before", true);
  renameSync(before, after);
  assemble("renamed", true);
  unlinkSync(after);
  assemble("tagged", true, ":locate-fixture:assembleRelease");
  copyFileSync(
    join(app, "build/outputs/apk/release/locate-fixture-release-unsigned.apk"),
    apk("release"),
  );

  mkdirSync(join(res, "values"), { recursive: true });
  writeFileSync(
    join(res, "values/ids.xml"),
    '<resources><item type="id" name="mobileuse_locate_xml_source"/></resources>',
  );
  assemble("reserved-baseline", false);
  assemble("reserved", true);
}

export function buildLocate() {
  // Both suites share one build even if Vitest schedules the device tests first.
  oncePerRun("locate-built", () => {
    const { selected }: { selected: string[] } = JSON.parse(
      readFileSync(join(runDirectory(), "run.json"), "utf8"),
    );
    build(selected.includes("locate-apk"));
  });
  const sdkPath = readFileSync(
    join(locateDirectory(), "project/locate-fixture/build/e2e/android-sdk.txt"),
    "utf8",
  ).trim();
  const aapt = ["35.0.0", "36.0.0"]
    .map((version) => join(sdkPath, "build-tools", version, "aapt2"))
    .find(existsSync);
  assert(aapt, "Install Android Build Tools 35.0.0 or 36.0.0");
  return aapt;
}
