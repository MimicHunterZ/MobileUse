import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const tsc = resolve(import.meta.dirname, "../../../node_modules/typescript/bin/tsc");

it("rejects a new DaemonMethod without a dispatch branch at compile time", () => {
  const result = spawnSync(
    process.execPath,
    [tsc, "-p", "tsconfig.unhandled.json", "--pretty", "false"],
    {
      cwd: import.meta.dirname,
      encoding: "utf8",
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout.trim()).toMatch(/^.*src\/server\.ts\(\d+,\d+\): error TS2366: [^\n]+$/);
});
