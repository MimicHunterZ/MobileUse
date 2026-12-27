import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const cli = join(root, "packages/cli");
const { name, version, license, type, bin, exports } = JSON.parse(
  readFileSync(join(cli, "package.json"), "utf8"),
);
const { engines } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
// The E2E launcher builds the workspace before loading any tests.
export function packBuiltCli(dest: string) {
  // Only the staged manifest is publishable. Keep workspace dependencies in the build graph.
  const cwd = mkdtempSync(join(tmpdir(), "mobileuse-pack-"));
  try {
    const dist = join(cwd, "dist");
    cpSync(join(cli, "dist"), dist, { recursive: true, filter: (file) => !file.endsWith(".map") });
    for (const file of [
      "bin.mjs",
      "daemon-bin.mjs",
      "mobileuse-console",
      "mobileuse-indigo",
      "mobileuse-orientation",
    ]) {
      accessSync(join(dist, file), constants.X_OK);
    }
    for (const file of [
      "index.mjs",
      "index.d.mts",
      "worker.mjs",
      "adb-watch.mjs",
      "mobileuse-drag.jar",
    ]) {
      accessSync(join(dist, file), constants.R_OK);
    }
    execFileSync("bash", [join(cli, "native/build-log-pipe.sh"), dist], { stdio: "inherit" });
    const skill = readFileSync(join(dist, "skills/mobileuse/SKILL.md"), "utf8");
    assert(skill.includes(`version: "${version}"`));
    copyFileSync(join(root, "LICENSE"), join(cwd, "LICENSE"));
    const notices = [
      "cli/node_modules/es-module-lexer/LICENSE",
      "mobileuse-daemon/node_modules/yaml/LICENSE",
      "protocol/node_modules/@sinclair/typebox/license",
    ].map(
      (path) =>
        `${path.split("node_modules/")[1]}\n${readFileSync(join(root, "packages", path), "utf8")}`,
    );
    writeFileSync(join(cwd, "THIRD_PARTY_NOTICES.txt"), notices.join("\n"));
    const manifest = {
      name,
      version,
      license,
      type,
      bin,
      exports,
      engines: { node: engines.node },
      repository: { type: "git", url: "git+https://github.com/MimicHunterZ/MobileUse.git" },
      publishConfig: { access: "public" },
    };
    writeFileSync(join(cwd, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
    mkdirSync(dest, { recursive: true });
    const file = execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--silent", "--pack-destination", dest],
      { cwd, encoding: "utf8" },
    ).trim();
    return join(dest, file);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}
if (import.meta.main) {
  const dest = resolve(process.argv[2] ?? join(root, "artifacts/npm"));
  for (const args of [
    ["run", "version:check"],
    ["run", "skills:check"],
    ["--filter", `${name}...`, "run", "build"],
  ]) {
    execFileSync("pnpm", args, { cwd: root, stdio: "inherit" });
  }

  console.log(packBuiltCli(dest));
}
