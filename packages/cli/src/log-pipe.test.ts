import { spawn } from "node:child_process";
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
import { expect, it, onTestFinished } from "vitest";

async function startLogs(mode: "drain" | "close") {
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

  // Shell creates a real anonymous pipe. FD 3 lets the test release its reader independently.
  const reader = mode === "drain" ? "cat" : "exec 0<&-; echo closed";
  const shell = spawn(
    "bash",
    [
      "-o",
      "pipefail",
      "-c",
      `exec 3<&0; "$@" </dev/null 3<&- | { read -r _ <&3; ${reader}; }`,
      "logs",
      process.execPath,
      join(import.meta.dirname, "bin.ts"),
      "logs",
      "--follow",
      "--launch",
      "--app",
      "test.app",
      "--timeout",
      "3s",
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
    async release() {
      const closed = mode === "close" && once(shell.stdout, "data");
      shell.stdin.end("release\n");
      if (closed) await closed;
    },
    result,
  };
}

const record = { source: "logcat" as const, message: "x".repeat(1024 * 1024) };
const ready = '{"ready":true}\n';

it("declines launch when the pipe closes before readiness", async () => {
  const logs = await startLogs("close");
  await logs.release();
  expect(await logs.send({ ready: true })).toBe(false);
  logs.finish();
  expect(await logs.result).toEqual({ code: 0, stdout: "closed\n", stderr: "" });
});

it("disconnects a quiet follow when its reader exits", async () => {
  const logs = await startLogs("close");
  expect(await logs.send({ ready: true })).toBe(true);
  await logs.release();
  expect(await logs.result).toEqual({ code: 0, stdout: "closed\n", stderr: ready });
  expect(logs.signal.aborted).toBe(true);
});

it("disconnects when a reader exits during a blocked write", async () => {
  const logs = await startLogs("close");
  expect(await logs.send({ ready: true })).toBe(true);
  const ack = logs.send({ records: [record] });
  expect(await Promise.race([ack, setTimeout(350)])).toBeUndefined();
  await logs.release();
  await expect(ack).rejects.toMatchObject({ code: "DISCONNECTED" });
  expect(await logs.result).toEqual({ code: 0, stdout: "closed\n", stderr: ready });
});

it("preserves a blocked reader and emits only the delivered JSON line", async () => {
  const logs = await startLogs("drain");
  expect(await logs.send({ ready: true })).toBe(true);
  const ack = logs.send({ records: [record] });
  expect(await Promise.race([ack, setTimeout(350)])).toBeUndefined();
  await logs.release();
  expect(await ack).toBe(true);
  logs.finish();
  expect(await logs.result).toEqual({
    code: 0,
    stdout: `${JSON.stringify(record)}\n`,
    stderr: ready,
  });
});
