import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMobileUsePaths } from "@mimichunterz/mobileuse-daemon/client";
import { expect, it } from "vitest";
import { commandArgs, parseArgv, scriptArgs } from "./argv.ts";
import { parseLogs } from "./commands/logs.ts";
import { runCli } from "./index.ts";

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

it("honors a selected app target without looking up a session", () => {
  const args = commandArgs(parseArgv(["logs"]), { MOBILEUSE_APP: "emulator-5554/com.example:123" });
  if (args.path !== "logs") throw new Error("Expected logs");
  expect(parseLogs(args, 1)).toEqual({
    device: "emulator-5554",
    app: ["com.example"],
    pid: [123],
    deadlineMs: 10001,
  });
});

it("includes the daemon startup wait in the log deadline", async () => {
  const home = mkdtempSync(join(tmpdir(), "mu-logs-"));
  const paths = resolveMobileUsePaths(home);
  try {
    writeFileSync(paths.startLockPath, "", { flag: "wx" });
    const result = await runCli(["logs", "--timeout", "45ms"], { paths, env: {} });
    expect(result).toMatchObject({ exitCode: 7, stdout: "" });
    expect(JSON.parse(result.stderr ?? "").error.code).toBe("TIMEOUT");
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

it("exits at the log deadline while the daemon handshake is pending", async () => {
  const home = mkdtempSync(join(tmpdir(), "mu-logs-"));
  let received = false;
  const server = createServer((socket) => {
    socket.on("data", () => {
      received = true;
    });
  });
  server.listen(resolveMobileUsePaths(home).socketPath);
  await once(server, "listening");
  try {
    const start = performance.now();
    const child = spawn(
      process.execPath,
      [join(import.meta.dirname, "bin.ts"), "logs", "--follow", "--timeout", "120ms"],
      { env: { ...process.env, MOBILEUSE_HOME: home } },
    );
    let stderr = "";
    child.stderr.setEncoding("utf8").on("data", (chunk) => {
      stderr += chunk;
    });
    expect(await once(child, "close")).toEqual([7, null]);
    expect(received).toBe(true);
    expect(JSON.parse(stderr).error.code).toBe("TIMEOUT");
    expect(performance.now() - start).toBeLessThan(2000);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  }
});

it.each([
  [["--follow=true", "logs"], "Flag --follow does not accept a value"],
  [["--tag", "--level", "info", "logs"], "Missing value for option --tag"],
  [["--unknown", "--launch=true", "logs"], "Unknown option: --unknown"],
] as const)(
  "reports the first invalid option before logs on stderr (%s)",
  async (args, message) => {
    const result = await runCli(args, { env: {} });
    expect(result).toMatchObject({ exitCode: 2, stdout: "" });
    expect(JSON.parse(result.stderr ?? "")).toMatchObject({
      command: "logs",
      error: { code: "INVALID_ARGS", message },
    });
  },
);

it("keeps a logs option value out of command detection", async () => {
  const result = await runCli(["--follow=true", "--tag", "logs", "tree"], { env: {} });
  expect(result.exitCode).toBe(2);
  expect(result.stderr).toBeUndefined();
  expect(JSON.parse(result.stdout).command).toBe("mobileuse");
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
  ["--follow", "--launch", "--app", "a:123"],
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
