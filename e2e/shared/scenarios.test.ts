import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { devicePlan } from "../../scripts/ci-matrix.ts";
import { availableSuites } from "../suites.ts";
import { collect } from "./selection.ts";

const root = resolve(import.meta.dirname, "../..");

test.each(["android", "ios"] as const)(
  "%s registers tests in every suite and lists exactly the runnable report cases",
  (platform) => {
    const apps = [platform, "flutter"] as const;
    const files = apps.flatMap((app) =>
      [...availableSuites(app, platform).keys()].map((suite) =>
        join(root, "e2e", app, `${suite}.e2e.ts`),
      ),
    );
    // Collect dynamic test registrations without running the device hooks.
    const registrations = collect(
      root,
      {
        ...process.env,
        MOBILEUSE_E2E_CASE: undefined,
        MOBILEUSE_E2E_PLATFORM: platform,
        MOBILEUSE_E2E_DEVICE: "collection-only",
      },
      files,
    );
    const tests = registrations.map(({ file, name }) => ({ file: join(root, file), name }));
    expect([...new Set(tests.map((t) => t.file))].sort()).toEqual(files.toSorted());
    for (const file of files) {
      const titles = tests.filter((t) => t.file === file).map((t) => t.name);
      expect(new Set(titles).size, file).toBe(titles.length);
    }
    // Catch renamed or deleted smoke cases in the workspace check, even when
    // this PR would never select their device job.
    for (const paths of [
      [],
      ["packages/cli/src/code-mode/execution.ts"],
      ["packages/mobileuse-daemon/src/input/doubletap.ts"],
      ["packages/mobileuse-daemon/src/input/track-progress.ts"],
      ["packages/mobileuse-daemon/src/eval/lldb-dap.ts"],
      ["packages/mobileuse-daemon/src/eval/flutter.ts"],
      ["sdk/android/mobileuse-compose/src/main/kotlin/ComposeProvider.kt"],
      ["e2e/ios/PathCheck.swift"],
    ]) {
      for (const { batches } of devicePlan(paths).jobs) {
        for (const batch of batches) {
          if (batch.platform !== platform || !batch.only) continue;
          const file = join(root, "e2e", batch.app, `${batch.suites[0]}.e2e.ts`);
          for (const name of batch.only) expect(tests).toContainEqual({ file, name });
        }
      }
    }
    if (platform === "android") {
      const tagged = registrations.filter((t) => t.tags.includes("android-kotlin"));
      const native = registrations.filter((t) => t.file === "e2e/android/eval.e2e.ts");
      expect(tagged.map((t) => t.file).sort()).toEqual([
        ...native.map((t) => t.file),
        "e2e/flutter/eval.e2e.ts",
        "e2e/flutter/logs.e2e.ts",
      ]);
      const android = tests.filter(
        (t) => t.file.includes("/e2e/android/") && t.name.startsWith("Android XML locate >"),
      );
      expect(new Set(android.map((t) => t.name)).size).toBe(android.length);
    }
    for (const app of apps) {
      const args = app === "flutter" ? [app, "--platform", platform] : [app];
      const output = execFileSync(process.execPath, ["e2e/run.ts", "test", ...args, "--list"], {
        cwd: root,
        encoding: "utf8",
      });
      const ids = output
        .trim()
        .split("\n")
        .map((line) => line.split("\t")[0]);
      const registered = tests
        .filter((test) => test.file === join(root, "e2e", app, "catalog.e2e.ts"))
        .map((test) => test.name.split(" ")[0]);
      expect(registered, app).toEqual(ids);
    }
  },
  30_000,
);
