import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vitest";

it("writes the entire JSON response to a pipe and preserves the exit code", () => {
  const option = `--${"x".repeat(96 * 1024)}`;
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "bin.ts"), option], {
    encoding: "utf8",
  });

  expect(result.status).toBe(2);
  expect(result.stderr).toBe("");
  expect(result.stdout.endsWith("\n")).toBe(true);
  expect(JSON.parse(result.stdout).error.message).toBe(`Unknown option: ${option}`);
});
