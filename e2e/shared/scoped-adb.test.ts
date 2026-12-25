import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

it.skipIf(process.platform === "win32")(
  "allows the scoped transport to read its OS version without opening other shell commands",
  ({ onTestFinished }) => {
    const home = mkdtempSync(join(tmpdir(), "mobileuse-scoped-adb-"));
    onTestFinished(() => rmSync(home, { recursive: true, force: true }));
    const adb = join(home, "adb");
    writeFileSync(
      adb,
      `#!/bin/sh
case "$*" in
  "-t 7 get-serialno") echo demo ;;
  "-t 8 get-serialno") echo other ;;
  *) echo "$@" ;;
esac
`,
      { mode: 0o700 },
    );
    function run(transport: string, property: string) {
      return spawnSync(
        process.execPath,
        [
          join(import.meta.dirname, "scoped-adb.mjs"),
          "-t",
          transport,
          "shell",
          "getprop",
          property,
        ],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            MOBILEUSE_E2E_REAL_ADB: adb,
            MOBILEUSE_E2E_SCOPED_DEVICE: "demo",
            MOBILEUSE_E2E_SCOPED_APP: "com.example.demo",
          },
        },
      );
    }
    expect(run("7", "ro.build.version.release")).toMatchObject({
      status: 0,
      stdout: "-t 7 shell getprop ro.build.version.release\n",
    });
    expect(run("8", "ro.build.version.release").status).toBe(1);
    expect(run("7", "ro.product.model").status).toBe(1);
  },
);
