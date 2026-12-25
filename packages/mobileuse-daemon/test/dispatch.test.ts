import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const tsc = resolve(import.meta.dirname, "../../../node_modules/typescript/bin/tsc");

it.each([
  ["unhandled", /TS2741: .*test\.unhandled/],
  ["mismatched", /TS2418: .*stopping.*locks/],
] as const)("rejects the %s daemon contract at compile time", (fixture, diagnostic) => {
  const result = spawnSync(
    process.execPath,
    [tsc, "-p", `tsconfig.${fixture}.json`, "--pretty", "false"],
    {
      cwd: import.meta.dirname,
      encoding: "utf8",
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.status).toBe(1);
  expect(result.stdout.trim().split(/\n(?=\S)/)).toEqual([
    expect.stringMatching(/^.*src\/server\.ts\(\d+,\d+\): error /),
  ]);
  expect(result.stdout).toMatch(diagnostic);
});
