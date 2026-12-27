import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A separate workspace build can replace dist while leaving the sources unchanged.
export function buildCli(root: string) {
  const stamp = join(root, "artifacts/cli-build");
  const inputs = globSync(
    [
      "packages/*/{src,native}/**/*",
      "packages/*/{package.json,tsdown.config.ts,tsconfig.json}",
      "protocol/schema/**/*",
      ".agents/skills/mobileuse/**/*",
      "pnpm-lock.yaml",
      "tsconfig.base.json",
    ],
    { cwd: root, withFileTypes: true },
  )
    .filter((file) => file.isFile())
    .map((file) => join(file.parentPath, file.name))
    .sort();
  const hash = createHash("sha256")
    .update(process.version)
    .update(process.platform)
    .update(process.arch);
  for (const file of inputs) hash.update(file).update("\0").update(readFileSync(file)).update("\0");
  const key = hash.digest("hex");
  const outputs = [
    "cli/dist/bin.mjs",
    "cli/dist/worker.mjs",
    "protocol/dist/index.mjs",
    "rpc/dist/index.mjs",
    "snapshot-test/dist/index.mjs",
    "mobileuse-daemon/dist/index.mjs",
    "mobileuse-daemon/dist/client.mjs",
    "mobileuse-daemon/dist/daemon-bin.mjs",
    "mobileuse-daemon/dist/adb-watch.mjs",
    "mobileuse-daemon/dist/mobileuse-drag.jar",
  ];
  if (process.platform === "darwin")
    outputs.push(
      "cli/dist/mobileuse-console",
      "cli/dist/mobileuse-indigo",
      "cli/dist/mobileuse-orientation",
      "cli/dist/daemon-bin.mjs",
      "cli/dist/skills/mobileuse/SKILL.md",
      "mobileuse-daemon/dist/mobileuse-console",
      "mobileuse-daemon/dist/mobileuse-indigo",
      "mobileuse-daemon/dist/mobileuse-orientation",
    );
  if (
    existsSync(stamp) &&
    readFileSync(stamp, "utf8") === key &&
    outputs.every((file) => {
      const path = join(root, "packages", file);
      return existsSync(path) && statSync(path).mtimeMs <= statSync(stamp).mtimeMs;
    })
  )
    return "reused";
  execFileSync("pnpm", ["run", "build"], { cwd: root, stdio: "inherit" });
  writeFileSync(stamp, key);
  return "built";
}

// CI prepares dist during device discovery. The normal launcher rechecks this
// same stamp and output set before each batch.
if (import.meta.main) {
  const root = join(import.meta.dirname, "../..");
  mkdirSync(join(root, "artifacts"), { recursive: true });
  const started = performance.now();
  const state = buildCli(root);
  console.log(`[ci] CLI: ${Math.round(performance.now() - started)} ms (${state})`);
}
