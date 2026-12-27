import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vitest";
import { installCli } from "./npm-install.ts";

test("an installed CLI must include its own Indigo helper", () => {
  const root = mkdtempSync(join(tmpdir(), "mobileuse-missing-helper-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const dest = join(root, "consumer"),
    src = join(root, "package"),
    dist = join(src, "dist");
  mkdirSync(dest);
  mkdirSync(dist, { recursive: true });
  writeFileSync(
    join(src, "package.json"),
    JSON.stringify({
      name: "@mimichunterz/mobileuse",
      version: "1.0.0",
      bin: { mobileuse: "dist/bin.mjs" },
    }),
  );
  for (const name of ["bin.mjs", "daemon-bin.mjs", "mobileuse-console"])
    writeFileSync(join(dist, name), "#!/usr/bin/env node\n", { mode: 0o755 });
  const archive = join(root, "broken.tgz");
  execFileSync("tar", ["-czf", archive, "-C", root, "package"]);
  expect(() => installCli(dest, archive, "1.0.0")).toThrow(/mobileuse-indigo/);
}, 15000);
