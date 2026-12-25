import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const root = resolve(import.meta.dirname, "../..");

test.each(["android", "ios"])(
  "%s lists exactly the runnable report cases",
  (platform) => {
    const apps = [platform, "flutter"];
    const files = apps.map((app) => join(root, "e2e", app, "catalog.e2e.ts"));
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
    for (const [index, app] of apps.entries()) {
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
        .filter((test) => test.file === files[index])
        .map((test) => test.name.split(" ")[0]);
      expect(registered, app).toEqual(ids);
    }
  },
  30_000,
);
