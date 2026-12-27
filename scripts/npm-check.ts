import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout } from "node:timers/promises";

const root = resolve(import.meta.dirname, "..");
const version = readFileSync(join(root, "VERSION"), "utf8").trim();
const tarball = resolve(
  process.argv[2] ?? join(root, "artifacts/npm", `mimichunterz-mobileuse-${version}.tgz`),
);
const cwd = mkdtempSync(join(tmpdir(), "mobileuse-npm-"));
const pkg = join(cwd, "node_modules/@mimichunterz/mobileuse");
const bin = join(cwd, "node_modules/.bin/mobileuse");
// Limit discovery to a fake adb and keep the daemon socket and Skill outside the user's home.
const env = { HOME: cwd, MOBILEUSE_HOME: join(cwd, "home"), PATH: cwd };
function mobileuse(...args: string[]) {
  const result = JSON.parse(
    execFileSync(bin, args, { cwd, env, encoding: "utf8", timeout: 15000 }),
  );
  assert(result.ok, JSON.stringify(result));
  return result.data;
}
try {
  writeFileSync(join(cwd, "package.json"), '{"private":true}');
  execFileSync(
    "npm",
    ["install", "--offline", "--no-audit", "--no-fund", "--ignore-scripts", tarball],
    { cwd },
  );
  const manifest = JSON.parse(readFileSync(join(pkg, "package.json"), "utf8"));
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
  ])
    accessSync(join(pkg, "dist", name), constants.X_OK);
  for (const name of ["adb-watch.mjs", "worker.mjs", "mobileuse-drag.jar", "index.d.mts"])
    accessSync(join(pkg, "dist", name), constants.R_OK);
  for (const arch of ["x64", "arm64", "ppc64", "s390x"])
    accessSync(join(pkg, "dist", `mobileuse-log-pipe-${arch}.node`), constants.R_OK);
  // Compile against the installed declaration with no workspace path aliases or ambient types.
  writeFileSync(
    join(cwd, "consumer.mts"),
    `
    import { CLI_VERSION, runCli, type CliRunOptions, type CliRunResult } from "@mimichunterz/mobileuse";
    const options: CliRunOptions = {};
    const result: CliRunResult = await runCli(["--version"], options);
    if (JSON.parse(result.stdout).data.cli !== CLI_VERSION) throw new Error("version mismatch");
  `,
  );
  execFileSync(
    join(root, "node_modules/.bin/tsc"),
    ["--strict", "--module", "NodeNext", "--noEmit", "consumer.mts"],
    { cwd, stdio: "inherit" },
  );
  execFileSync(process.execPath, ["consumer.mts"], { cwd, env });
  symlinkSync(process.execPath, join(cwd, "node"));
  writeFileSync(
    join(cwd, "adb"),
    '#!/bin/sh\necho "$@" >> "$HOME/adb.log"\nif [ "$1" = track-devices ]; then exec /bin/sleep 30; fi\n',
    { mode: 0o755 },
  );
  const versions = mobileuse("--version");
  assert.equal(versions.cli, version);
  assert.equal(versions.daemon, version);
  assert(mobileuse("--help").commands.includes("skill install [--dir path]"));
  assert.equal(mobileuse("run", "const x: number = 42; return x"), 42);
  assert.equal(mobileuse("daemon", "status").running, false);
  const skill = join(cwd, ".agents/skills/mobileuse");
  assert.deepEqual(mobileuse("skill", "install"), { path: skill, version });
  assert.deepEqual(readdirSync(join(pkg, "dist/skills")), ["mobileuse"]);
  const source = join(root, ".agents/skills/mobileuse");
  for (const file of readdirSync(source, { recursive: true, encoding: "utf8" })) {
    if (file.endsWith(".md"))
      assert.deepEqual(readFileSync(join(skill, file)), readFileSync(join(source, file)), file);
  }
  // Simulate an older installation missing one of this release's pages.
  const page = join(skill, "references/skill-install.md");
  rmSync(page);
  mobileuse("skill", "install");
  assert(existsSync(page));
  try {
    assert.deepEqual(mobileuse("run", "return await mobileuse.locks()"), { locks: [] });
    assert.equal(mobileuse("daemon", "status").version, version);
    assert.match(readFileSync(join(cwd, "adb.log"), "utf8"), /^track-devices -l$/m);
  } finally {
    mobileuse("daemon", "stop");
    for (let i = 0; i < 50 && existsSync(join(env.MOBILEUSE_HOME, "daemon.sock")); i++)
      await setTimeout(100);
    assert.equal(mobileuse("daemon", "status").running, false);
  }
  console.log(
    "Verified offline installation, CLI, worker, mobileuse-daemon, adb watcher and Skill",
    versions,
  );
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
