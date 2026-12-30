import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

// Check the tarball outside the workspace, with no network or lifecycle scripts.
export function installCli(cwd: string, tarball: string, version: string) {
  const pkg = join(cwd, "node_modules/@mimichunterz/mobileuse");
  const bin = join(cwd, "node_modules/.bin/mobileuse");
  writeFileSync(join(cwd, "package.json"), '{"private":true}');
  execFileSync(
    "npm",
    ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", tarball],
    { cwd, env: { ...process.env, npm_config_cache: join(cwd, ".cache") } },
  );
  const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
  assert.equal(manifest.name, "@mimichunterz/mobileuse");
  assert.equal(manifest.version, version);
  assert(!JSON.stringify(manifest).includes("workspace:"));
  assert.deepEqual(
    Object.keys(JSON.parse(readFileSync(join(cwd, "package-lock.json"), "utf8")).packages),
    ["", "node_modules/@mimichunterz/mobileuse"],
  );
  for (const name of [
    "bin.mjs",
    "daemon-bin.mjs",
    "mobileuse-console",
    "mobileuse-indigo",
    "mobileuse-orientation",
    "mobileuse-hid-counter",
  ]) {
    const path = join(pkg, "dist", name);
    assert(statSync(path).isFile(), name);
    accessSync(path, constants.X_OK);
  }
  for (const name of ["adb-watch.mjs", "worker.mjs", "mobileuse-touch.jar", "index.d.mts"])
    accessSync(join(pkg, "dist", name), constants.R_OK);
  for (const arch of ["x64", "arm64", "ppc64", "s390x"])
    accessSync(join(pkg, "dist", `mobileuse-log-pipe-${arch}.node`), constants.R_OK);

  assert.equal(realpathSync(bin), realpathSync(join(pkg, "dist/bin.mjs")));
  if (process.platform === "darwin") {
    for (const [name, minimum] of [
      ["mobileuse-indigo", "15.6"],
      ["mobileuse-console", "15.6"],
      ["mobileuse-orientation", "15.0"],
      ["mobileuse-hid-counter", "15.0"],
    ] as const) {
      const metadata = execFileSync("xcrun", ["vtool", "-show-build", join(pkg, "dist", name)], {
        encoding: "utf8",
      });
      assert.equal(metadata.match(/^\s*minos (\S+)$/m)?.[1], minimum, name);
    }
  }
  return { pkg, bin };
}
