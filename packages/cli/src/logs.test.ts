import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { expect, it } from "vitest";
import { commandArgs, parseArgv, scriptArgs } from "./argv.ts";
import { parseLogs } from "./commands/logs.ts";

it("parses the same log filters for the shell and scripts", () => {
  const args = commandArgs(
    parseArgv([
      "-a",
      "a",
      "logs",
      "--app=b",
      "--pid",
      "0",
      "--pid",
      "3",
      "--tag",
      "A",
      "--tag=B",
      "--since",
      "3s",
      "--since",
      "1m",
      "--timeout",
      "1s",
    ]),
    { MOBILEUSE_APP: "ignored" },
  );
  const script = scriptArgs(
    "logs",
    [],
    { app: ["a", "b"], pid: [0, 3], tag: ["A", "B"], since: "1m", timeout: "1s" },
    { device: undefined, app: undefined, lock: undefined, file: undefined, timeout: "10s" },
  );
  if (args.path !== "logs" || script.path !== "logs") throw new Error("Expected logs");
  expect(parseLogs(args, 1)).toEqual({
    app: ["a", "b"],
    pid: [0, 3],
    tag: ["A", "B"],
    sinceMs: 60000,
    deadlineMs: 1001,
  });
  expect(parseLogs(script, 1)).toEqual(parseLogs(args, 1));
  expect(() => parseArgv(["tree", "-a", "a", "--app", "b"])).toThrow(/Repeated/);
});

it.each([
  ["--level", "notice"],
  ["--tag", ""],
  ["--pid", "-2"],
  ["--tid", "1.5"],
  ["--since", "0m"],
  ["--timeout", "1m", "--timeout", "2s"],
  ["-d", "a", "--device", "b"],
  ["--lock", "a", "-l", "b"],
  ["--launch"],
  ["--app", "a", "--launch"],
  ["--launch", "--follow"],
  ["--follow", "--launch", "--app", "a", "--app", "b"],
  ["--mark"],
  ["--clear"],
  ["--wait", "1s"],
  ["export"],
])("keeps invalid log arguments out of stdout (%s)", (...args) => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "bin.ts"), "logs", ...args],
    { encoding: "utf8" },
  );
  expect(result.stdout).toBe("");
  expect(result.status).toBe(2);
  expect(JSON.parse(result.stderr)).toMatchObject({
    command: "logs",
    error: { code: "INVALID_ARGS" },
  });
});
