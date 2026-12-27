import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { accessSync, constants, mkdtempSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "vitest";
import { ROOT } from "../shared/cli.ts";
import { output } from "./host.ts";
import { tap } from "./tap.ts";

test("packed CLI and bundled Indigo helpers", async () => {
  const root = mkdtempSync("/tmp/mobileuse-pack-");
  try {
    for (const name of ["protocol", "rpc", "mobileuse-daemon", "cli"])
      execFileSync("pnpm", ["pack", "--pack-destination", root], {
        cwd: join(ROOT, "packages", name),
      });
    execFileSync(
      "npm",
      [
        "install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        ...readdirSync(root)
          .filter((f) => f.endsWith(".tgz"))
          .map((f) => join(root, f)),
      ],
      { cwd: root },
    );
    const modules = join(root, "node_modules"),
      cli = join(modules, ".bin/mobileuse"),
      dist = join(modules, "@mimichunterz/mobileuse-daemon/dist"),
      helper = join(dist, "mobileuse-indigo");
    for (const file of [
      cli,
      helper,
      join(dist, "mobileuse-console"),
      join(dist, "mobileuse-orientation"),
    ]) {
      assert(statSync(file).isFile());
      accessSync(file, constants.X_OK);
    }
    assert.match(output("xcrun", "vtool", "-show-build", helper), /^\s*minos 15\.6$/m);
    assert.match(
      output("xcrun", "vtool", "-show-build", join(dist, "mobileuse-console")),
      /^\s*minos 15\.6$/m,
    );
    await tap([cli], helper);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 900000);
