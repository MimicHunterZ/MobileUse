import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, it } from "vitest";
import { build } from "./build.ts";
import { checkApk } from "./release.ts";

const app = join(import.meta.dirname, "build/snapshot_demo");
const size = join(app, "build/release-size");
beforeAll(() => {
  build();
  execFileSync(
    "flutter",
    [
      "build",
      "apk",
      "--release",
      "--target-platform=android-arm64",
      "--analyze-size",
      `--code-size-directory=${size}`,
    ],
    { cwd: app, stdio: "inherit" },
  );
}, 600000);
it.each(["debug", "release"] as const)("verifies SDK isolation in %s APK", (mode) => {
  checkApk(app, mode, readFileSync(join(import.meta.dirname, "../../VERSION"), "utf8").trim());
});
