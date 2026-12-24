import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, globSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A separate workspace build can replace dist while leaving the sources unchanged.
export function buildCli(root: string) {
  const stamp = join(root, "artifacts/cli-build");
  const inputs = globSync(
    [
      "packages/*/{src,native}/**/*",
      "packages/*/{package.json,tsdown.config.ts,tsconfig.json}",
      "protocol/schema/**/*",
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
    "mused/dist/index.mjs",
    "mused/dist/client.mjs",
    "mused/dist/daemon-bin.mjs",
    "mused/dist/adb-watch.mjs",
    "mused/dist/muse-drag.jar",
  ];
  if (process.platform === "darwin")
    outputs.push("mused/dist/muse-indigo", "mused/dist/muse-orientation");
  if (
    existsSync(stamp) &&
    readFileSync(stamp, "utf8") === key &&
    outputs.every((file) => {
      const path = join(root, "packages", file);
      return existsSync(path) && statSync(path).mtimeMs <= statSync(stamp).mtimeMs;
    })
  )
    return;
  execFileSync("pnpm", ["run", "build"], { cwd: root, stdio: "inherit" });
  writeFileSync(stamp, key);
}
