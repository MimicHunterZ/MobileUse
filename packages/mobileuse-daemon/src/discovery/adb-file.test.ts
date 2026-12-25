import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { AdbBackend } from "./adb-backend.ts";

function fixture() {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-adb-file-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const backend = new AdbBackend(process.execPath, home);
  const path = join(home, "payload.apk");
  return {
    path,
    run: (script: string, bytes: number, signal?: AbortSignal, timeout = 5000) =>
      backend.runAdb(["-e", script], timeout, signal, { path, bytes }),
  };
}

it("streams raw bytes beyond the text buffer limit and drains stderr", async () => {
  const { run, path } = fixture();
  const size = 17 * 1024 * 1024;
  const result = await run(
    `process.stderr.write("w".repeat(131072)); process.stdout.write(Buffer.alloc(${size}, 0xfe))`,
    size,
  );
  expect(result.stdout).toBe("");
  expect(result.stderr).toHaveLength(4096);
  expect(readFileSync(path).equals(Buffer.alloc(size, 0xfe))).toBe(true);
});

it.each([
  ["process.stdout.write('a')", /incomplete/i],
  ["process.stdout.write('abc');setInterval(()=>{},1000)", /exceeds/i],
  [
    "process.stdout.write('ab');process.stderr.write('read failed');process.exitCode=1",
    /read failed/,
  ],
] as const)("rejects a failed or mismatched binary transfer (%s)", async (script, reason) => {
  const { run, path } = fixture();
  await expect(run(script, 2)).rejects.toThrow(reason);
  expect(statSync(path).size).toBeLessThanOrEqual(2);
});

it("preserves cancellation even while waiting for exit after stdout closes", async () => {
  const { run } = fixture();
  const controller = new AbortController();
  const reason = new Error("disconnected");
  const result = run("process.stdout.end('ab');setInterval(()=>{},1000)", 2, controller.signal);
  setTimeout(() => controller.abort(reason), 150);
  await expect(result).rejects.toBe(reason);
});

it("stops a stalled transfer on timeout", async () => {
  const { run } = fixture();
  await expect(run("setInterval(()=>{},1000)", 1, undefined, 100)).rejects.toMatchObject({
    code: "TIMEOUT",
  });
});
