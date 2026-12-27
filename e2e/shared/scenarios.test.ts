import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";
import { availableSuites } from "../suites.ts";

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
    const tests: { file: string; name: string }[] = JSON.parse(
      execFileSync(
        "pnpm",
        [
          "exec",
          "vitest",
          "list",
          "--no-staticParse",
          "--config",
          "e2e/vitest.config.ts",
          ...files,
          "--json",
        ],
        {
          cwd: root,
          encoding: "utf8",
          env: {
            ...process.env,
            MOBILEUSE_E2E_CASE: undefined,
            MOBILEUSE_E2E_PLATFORM: platform,
            MOBILEUSE_E2E_DEVICE: "collection-only",
          },
        },
      ),
    );
    expect([...new Set(tests.map((t) => t.file))].sort()).toEqual(files.toSorted());
    for (const file of files) {
      const titles = tests.filter((t) => t.file === file).map((t) => t.name);
      expect(new Set(titles).size, file).toBe(titles.length);
    }
    if (platform === "android") {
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
