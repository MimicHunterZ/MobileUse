import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

const bin = join(import.meta.dirname, "bin.ts");

function run(args: string[], input?: string) {
  const home = join(tmpdir(), randomUUID());
  const result = spawnSync(process.execPath, [bin, "run", ...args], {
    input,
    env: { ...process.env, MUSE_HOME: home },
    encoding: "utf8",
    timeout: 5000,
  });
  expect(result.error).toBeUndefined();
  expect(existsSync(home)).toBe(false);
  const envelope = JSON.parse(result.stdout);
  expect(envelope).toMatchObject({ command: "run", meta: { schema: "muse.v1" } });
  return { envelope, status: result.status, stderr: result.stderr };
}

it("executes typed inline code in a fresh process with the CLI as parent", () => {
  const code = `
    const previous = globalThis.value
    const value: number = await Promise.resolve(42)
    globalThis.value = value
    return { previous: previous ?? null, value, pid: process.pid, parent: process.ppid }
  `;
  const first = run([code]);
  expect(first.status).toBe(0);
  expect(first.envelope).toMatchObject({ ok: true, data: { previous: null, value: 42 } });
  expect(first.envelope.data.parent).not.toBe(process.pid);
  const second = run([code]);
  expect(second.envelope.data.previous).toBeNull();
  expect(second.envelope.data.pid).not.toBe(first.envelope.data.pid);
});

it("reads multiline TypeScript from stdin and keeps logs out of a large JSON response", () => {
  const result = run(
    [],
    `
    const first: string = await Promise.resolve("x")
    console.log("trace")
    process.stdout.write("progress")
    return [first.repeat(256 * 1024), false]
  `,
  );
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("trace\nprogress");
  expect(result.envelope.data).toEqual(["x".repeat(256 * 1024), false]);
});

it.each([
  ["const result: number = 'done'; return result", "done"],
  ["await Promise.resolve(42)", null],
] as const)("starts the bundled worker and returns the explicit value for %s", (source, data) => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../dist/bin.mjs"), "run", source],
    {
      cwd: tmpdir(),
      encoding: "utf8",
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ command: "run", ok: true, data });
});

it.each([
  ["<stdin>", "const x = ;", "SyntaxError", 11],
  ["<inline>", 'throw new TypeError("broken")', "TypeError", 7],
  ["<inline>", 'Promise.reject(new Error("late")); return 8', "Error", 16],
] as const)(
  "locates an uncaught failure at the original %s statement %s",
  (source, body, name, column) => {
    const script = `const x0: number = await Promise.resolve(0)\n${body}`;
    const { envelope, status } = source === "<stdin>" ? run([], script) : run([script]);
    expect(status).not.toBe(0);
    expect(envelope).toMatchObject({
      ok: false,
      error: {
        message: expect.any(String),
        data: { source, name, line: 2, column, stack: expect.stringContaining(`${source}:2`) },
      },
    });
  },
);

it("reports a script that exits before posting a result", () => {
  const { envelope, status } = run(["process.exit(1)"]);
  expect(status).toBe(1);
  expect(envelope).toMatchObject({
    ok: false,
    error: { code: "INTERNAL", data: { source: "<inline>", exitCode: 1 } },
  });
});

it.skipIf(process.platform === "win32")("reaps an active worker on cancellation", async () => {
  const child = spawn(process.execPath, [
    bin,
    "run",
    "console.error(process.pid); await new Promise(resolve => setTimeout(resolve, 10000))",
    "--timeout",
    "1ms",
  ]);
  const exited = once(child, "exit");
  const [pid] = await once(child.stderr, "data");
  const worker = Number(pid);
  expect(worker).toBeGreaterThan(1);
  child.kill("SIGTERM");
  await exited;
  expect(() => process.kill(worker, 0)).toThrow(/ESRCH/);
});

it("attributes an incomplete expression to the end of the original script", () => {
  const result = run(["const x ="]);
  expect(result.envelope.error.data).toMatchObject({ source: "<inline>", line: 1, column: 10 });
});

it("drains script logs to stderr before releasing a worker with an active timer", () => {
  const result = run(['setInterval(() => {}, 1000); process.stdout.write("x".repeat(512 * 1024))']);
  expect(result.status).toBe(0);
  expect(result.stderr.length).toBe(512 * 1024);
  expect(result.envelope.data).toBeNull();
});
