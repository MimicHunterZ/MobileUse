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

it.each(["tap", "longpress"])(
  "rejects invalid %s targets and options before submitting input",
  async (command) => {
    const { runCli } = await import("./index.ts");
    for (const args of [
      [],
      ["@9007199254740992"],
      ["@1", "1,2"],
      ["@0"],
      ["-1,0"],
      ["0,-1"],
      ["NaN,1"],
      ["1,Infinity"],
      ["1,"],
      ["1,2,3"],
      ["1,2", "3,4"],
      ["1,2", "--id", "button"],
      ["1,2", "--find", "OK"],
      ["1,2", "--class", "Button"],
      ["1,2", "--exact"],
      ["1,2", "--full"],
      ["1,2", "--app="],
      ["1,2", "--device", "a", "-d", "b"],
    ]) {
      const result = await runCli([command, ...args], { env: {} });
      expect(result.exitCode).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        command,
        ok: false,
        error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
      });
    }
  },
);

it("rejects invalid or inapplicable press durations before connecting", async () => {
  const { runCli } = await import("./index.ts");
  for (const args of [
    ["tap", "@1", "--duration", "800"],
    ["longpress", "@1", "--duration"],
    ["longpress", "@1", "--duration=800", "--duration", "600"],
    ...[
      "",
      "0",
      "-10",
      "1.2",
      "+1",
      "1e3",
      "1s",
      "800ms",
      " 1",
      "Infinity",
      "NaN",
      "2147483648",
      "9007199254740993",
      "9".repeat(400),
    ].map((raw) => ["longpress", "1,2", "--duration", raw]),
  ]) {
    const result = await runCli(args, { env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: args[0],
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
});

it("rejects ambiguous swipe paths and invalid units before connecting", async () => {
  const { runCli } = await import("./index.ts");
  for (const args of [
    [],
    ["up", "down"],
    ["@1"],
    ["1,2"],
    ["@1", "3,4"],
    ["1,2", "@1"],
    ["1,2", "1,2"],
    ["1,2", "3,4", "up"],
    ["1,2", "3,4", "--distance", "1"],
    ["up", "--duration", "300ms"],
    ["right", "--distance=3", "--distance=4"],
    ...["0", "-1", "1.2", "2px", "1e2", "NaN", "Infinity", "0.0", ""].map((v) => [
      "down",
      "--distance",
      v,
    ]),
  ]) {
    const result = await runCli(["swipe", ...args], { env: {} });
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: "swipe",
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
});
