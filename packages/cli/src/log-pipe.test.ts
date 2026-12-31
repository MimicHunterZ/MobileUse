import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  MOBILEUSE_DAEMON_VERSION,
  resolveMobileUsePaths,
} from "@mimichunterz/mobileuse-daemon/client";
import {
  DaemonMethod,
  LOGS_DELIVER,
  type LogPayload,
  PROTOCOL_VERSION,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { describe, expect, it, onTestFinished } from "vitest";

const source = "bin.ts";

async function startLogs(entry: string, program: string, prefix: string[], timeout: string) {
  const home = mkdtempSync(join(tmpdir(), "mu-pipe-"));
  const start = Promise.withResolvers<{ rpc: RpcConnection; id: string; signal: AbortSignal }>();
  const finish = Promise.withResolvers<void>();
  const server = createServer((socket) => {
    const rpc = new RpcConnection(socket);
    rpc.onRequest(async ({ method, id }, signal) => {
      if (method === DaemonMethod.CLI_HELLO)
        return { protocol: PROTOCOL_VERSION, daemonVersion: MOBILEUSE_DAEMON_VERSION };
      if (method !== DaemonMethod.LOGS) throw new Error(`Unexpected method ${method}`);
      start.resolve({ rpc, id, signal });
      await Promise.race([finish.promise, once(signal, "abort")]);
      return {};
    });
  });
  server.listen(resolveMobileUsePaths(home).socketPath);
  await once(server, "listening");

  const shell = spawn(
    program,
    [
      ...prefix,
      process.execPath,
      join(import.meta.dirname, entry),
      "logs",
      "--follow",
      "--launch",
      "--app",
      "test.app",
      "--timeout",
      timeout,
    ],
    { env: { ...process.env, MOBILEUSE_HOME: home } },
  );
  let stdout = "";
  let stderr = "";
  shell.stdout.setEncoding("utf8").on("data", (data) => {
    stdout += data;
  });
  shell.stderr.setEncoding("utf8").on("data", (data) => {
    stderr += data;
  });
  const result = once(shell, "close").then(([code]) => ({ code, stdout, stderr }));
  onTestFinished(async () => {
    shell.stdin.end();
    finish.resolve();
    await result;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(home, { recursive: true, force: true });
  });
  const { rpc, id, signal } = await start.promise;
  return {
    signal,
    send: (payload: LogPayload) => rpc.request(LOGS_DELIVER, { requestId: id, payload }),
    finish: finish.resolve,
    disconnect: () => rpc.close(),
    release: () => shell.stdin.end("release\n"),
    output: shell.stdout,
    result,
  };
}

const record = { source: "logcat" as const, message: "x".repeat(1024 * 1024) };
const ready = '{"ready":true}\n';

describe.each([source, "../dist/bin.mjs"])("%s", (entry) => {
  function startPipe(mode: "drain" | "close") {
    // FD 3 lets the test release a real anonymous pipe reader independently.
    const reader = mode === "drain" ? "cat" : "exec 0<&-; echo closed";
    const script = `exec 3<&0; "$@" </dev/null 3<&- | { read -r _ <&3; ${reader}; }`;
    return startLogs(entry, "bash", ["-o", "pipefail", "-c", script, "logs"], "3s");
  }

  it("declines launch when the pipe closes before readiness", async () => {
    const logs = await startPipe("close");
    const closed = once(logs.output, "data");
    logs.release();
    await closed;
    expect(await logs.send({ ready: true })).toBe(false);
    logs.finish();
    expect(await logs.result).toEqual({ code: 0, stdout: "closed\n", stderr: "" });
  });

  it("disconnects a quiet follow when its reader exits", async () => {
    const logs = await startPipe("close");
    expect(await logs.send({ ready: true })).toBe(true);
    logs.release();
    expect(await logs.result).toEqual({ code: 0, stdout: "closed\n", stderr: ready });
    expect(logs.signal.aborted).toBe(true);
  });

  it("disconnects when a reader exits during a blocked write", async () => {
    const logs = await startPipe("close");
    expect(await logs.send({ ready: true })).toBe(true);
    const ack = logs.send({ records: [record] });
    expect(await Promise.race([ack, setTimeout(350)])).toBeUndefined();
    logs.release();
    await expect(ack).rejects.toMatchObject({ code: "DISCONNECTED" });
    expect(await logs.result).toEqual({ code: 0, stdout: "closed\n", stderr: ready });
  });

  it("preserves a blocked reader and emits only the delivered JSON line", async () => {
    const logs = await startPipe("drain");
    expect(await logs.send({ ready: true })).toBe(true);
    const ack = logs.send({ records: [record] });
    expect(await Promise.race([ack, setTimeout(350)])).toBeUndefined();
    logs.release();
    expect(await ack).toBe(true);
    logs.finish();
    expect(await logs.result).toEqual({
      code: 0,
      stdout: `${JSON.stringify(record)}\n`,
      stderr: ready,
    });
  });
});

const outputDriver = `
import errno, os, pty, subprocess, sys, termios, tty
mode = sys.argv[1]
full = mode.startswith("full-")
reader, writer = os.pipe() if "pipe" in mode else pty.openpty()
if "pipe" not in mode:
    tty.setraw(writer)
if full:
    os.set_blocking(writer, False)
    for size in (65536, 1):
        try:
            while True:
                os.write(writer, b"x" * size)
        except BlockingIOError:
            pass
    os.set_blocking(writer, True)
    if os.isatty(writer):
        # A PTY can regain write capacity after EAGAIN even without a reader draining it.
        termios.tcflow(writer, termios.TCOOFF)
child = subprocess.Popen(sys.argv[2:], stdout=subprocess.PIPE if full else writer,
                         stderr=writer if full or mode in ("shared", "live") else None)
os.close(writer)
try:
    if mode.endswith("-close"):
        sys.stdin.readline()
        child.stdout.close()
    if mode == "drain" or mode.endswith("-resume"):
        sys.stdin.readline()
    elif mode != "live":
        sys.exit(child.wait(timeout=1.8))
    while True:
        try:
            block = os.read(reader, 65536)
        except OSError as error:
            if error.errno == errno.EIO:
                break
            raise
        if not block:
            break
        sys.stdout.buffer.write(block)
    sys.exit(child.wait(timeout=1.8))
finally:
    os.close(reader)
    if child.poll() is None:
        child.kill()
        child.wait()
`;

it.each([["--launch"], ["--unknown"], ["--level", "notice"]])(
  "limits blocked log argument errors to the requested deadline (%s)",
  (...args) => {
    const started = performance.now();
    const result = spawnSync(
      "python3",
      [
        "-c",
        outputDriver,
        "full-pipe",
        process.execPath,
        join(import.meta.dirname, source),
        "logs",
        ...args,
        "--timeout=200ms",
      ],
      { encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(2);
    expect(performance.now() - started).toBeGreaterThanOrEqual(200);
  },
);

it("only waits for the time left after a disconnect", async () => {
  const logs = await startLogs(source, "python3", ["-c", outputDriver, "full-pipe"], "1s");
  await setTimeout(500);
  const disconnected = performance.now();
  logs.disconnect();
  expect((await logs.result).code).toBe(8);
  expect(performance.now() - disconnected).toBeLessThan(850);
});

it("flushes the original error when stderr resumes before the deadline", async () => {
  const logs = await startLogs(source, "python3", ["-c", outputDriver, "full-pipe-resume"], "2s");
  logs.disconnect();
  expect(await Promise.race([logs.result, setTimeout(150)])).toBeUndefined();
  logs.release();
  const { code, stdout } = await logs.result;
  expect(code).toBe(8);
  expect(JSON.parse(stdout.replace(/^x+/, "")).error.code).toBe("DISCONNECTED");
});

it.each(["pipe", "tty", "pipe-close", "tty-close"])(
  "cancels a pending ready message with full stderr (%s)",
  async (mode) => {
    const close = mode.endsWith("-close");
    const logs = await startLogs(
      source,
      "python3",
      ["-c", outputDriver, `full-${mode}`],
      close ? "3s" : "500ms",
    );
    const ack = logs.send({ ready: true });
    if (close) {
      expect(await Promise.race([ack, setTimeout(100)])).toBeUndefined();
      logs.release();
    }
    await expect(ack).rejects.toMatchObject({ code: "DISCONNECTED" });
    const { code, stderr } = await logs.result;
    expect(code, stderr).toBe(close ? 0 : 7);
    expect(logs.signal.aborted).toBe(true);
  },
);

it.each(["separate", "shared"])(
  "times out without draining a terminal with %s stderr",
  async (mode) => {
    const logs = await startLogs(source, "python3", ["-c", outputDriver, mode], "500ms");
    expect(await logs.send({ ready: true })).toBe(true);
    const ack = logs.send({ records: [record] });
    await expect(ack).rejects.toMatchObject({ code: "DISCONNECTED" });
    const { code, stderr } = await logs.result;
    expect(code, stderr).toBe(7);
    expect(logs.signal.aborted).toBe(true);
    if (mode === "separate") {
      expect(stderr.startsWith(ready)).toBe(true);
      expect(JSON.parse(stderr.slice(ready.length)).error.code).toBe("TIMEOUT");
    }
  },
);

it("delivers readiness and timeout to a shared terminal that is still draining", async () => {
  const logs = await startLogs(source, "python3", ["-c", outputDriver, "live"], "500ms");
  expect(await logs.send({ ready: true })).toBe(true);
  const { code, stdout } = await logs.result;
  expect(code).toBe(7);
  expect(stdout.startsWith(ready)).toBe(true);
  expect(JSON.parse(stdout.slice(ready.length)).error.code).toBe("TIMEOUT");
});

it("drains a paused terminal without acknowledging partial JSON", async () => {
  const logs = await startLogs(source, "python3", ["-c", outputDriver, "drain"], "3s");
  expect(await logs.send({ ready: true })).toBe(true);
  const row = { source: "logcat" as const, message: "中文🙂".repeat(65536) };
  const ack = logs.send({ records: [row] });
  expect(await Promise.race([ack, setTimeout(350)])).toBeUndefined();
  logs.release();
  expect(await ack).toBe(true);
  logs.finish();
  expect(await logs.result).toEqual({ code: 0, stdout: `${JSON.stringify(row)}\n`, stderr: ready });
});

it("keeps delivering logs when stderr closes before readiness", async () => {
  const logs = await startLogs(source, "bash", ["-c", '"$@" 2> >(true)', "logs"], "3s");
  expect(await logs.send({ ready: true })).toBe(true);
  const row = { source: "logcat" as const, message: "delivered" };
  expect(await logs.send({ records: [row] })).toBe(true);
  logs.finish();
  expect(await logs.result).toEqual({ code: 0, stdout: `${JSON.stringify(row)}\n`, stderr: "" });
});

it.each([false, true])("preserves timeout after stderr closes with blocked=%s", async (blocked) => {
  // Keep the blocked reader open until the CLI exits. An independent sleep can close
  // it during a cold start, turning the intended timeout into a successful disconnect.
  const script = `
import subprocess, sys
output = subprocess.PIPE if sys.argv[1] == "blocked" else None
child = subprocess.Popen(sys.argv[2:], stdout=output, stderr=subprocess.PIPE)
try:
    with child.stderr:
        sys.stdout.buffer.write(child.stderr.readline())
    sys.exit(child.wait(timeout=2))
finally:
    if child.poll() is None:
        child.kill()
        child.wait()
`;
  const logs = await startLogs(
    source,
    "python3",
    ["-c", script, blocked ? "blocked" : "live"],
    "500ms",
  );
  expect(await logs.send({ ready: true })).toBe(true);
  if (blocked)
    await expect(logs.send({ records: [record] })).rejects.toMatchObject({ code: "DISCONNECTED" });
  expect(await logs.result).toEqual({ code: 7, stdout: ready, stderr: "" });
});
