import { randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSchema, DaemonMethod, daemonContracts } from "@mimichunterz/mobileuse-protocol";
import { assert, expect, it, onTestFinished } from "vitest";
import { hello, listen } from "../test/daemon.ts";
import { runCli } from "./index.ts";

const file = join(tmpdir(), `mobileuse-${randomUUID()}.dart`);
const code = "final text = '保留';\nreturn text;\n";
const env = { MOBILEUSE_DEVICE: "device", MOBILEUSE_LOCK: "lock_test", MOBILEUSE_APP: "com.demo" };

it.each([
  {
    method: DaemonMethod.FIND,
    cli: ["find", "保留", "--class", "Button", "--id", "save", "--exact"],
    script:
      'await mobileuse.find({ text: "保留", className: "Button", testId: "save", exact: true })',
    params: { app: "com.demo", text: "保留", className: "Button", testId: "save", exact: true },
  },
  {
    method: DaemonMethod.EVAL,
    cli: [
      "eval",
      "@00012",
      "--runtime",
      "flutter",
      "--thread",
      "main",
      "--library",
      " demo.dart ",
      "--file",
      file,
    ],
    script: `await mobileuse.eval({
      target: "@00012", runtime: "flutter", thread: "main",
      library: " demo.dart ", file: ${JSON.stringify(file)}
    })`,
    params: {
      app: "com.demo",
      target: "@12",
      runtime: "flutter",
      thread: "main",
      library: "demo.dart",
      file,
      code,
    },
  },
  {
    method: DaemonMethod.LOGS,
    cli: [
      "logs",
      "--launch",
      "--follow",
      "--process=demo",
      "--pid=030",
      "--tid=0",
      "--tid=4",
      "--level=info",
      "--level=warn",
      "--text=A",
      "--text=B",
      "--tag=demo",
      "--since=2s",
    ],
    script: `await mobileuse.logs({
      launch: true, follow: true, process: "demo", pid: 30, tid: [0, 4], level: ["info", "warn"],
      text: ["A", "B"], tag: "demo", since: "2s", onRecord() {}, onReady() {}
    })`,
    params: {
      app: ["com.demo"],
      launch: true,
      follow: true,
      process: ["demo"],
      pid: [30],
      tid: [0, 4],
      level: ["info", "warn"],
      text: ["A", "B"],
      tag: ["demo"],
      sinceMs: 2000,
    },
  },
])(
  "sends the same $method RPC from CLI and scripts without retry on disconnect",
  async ({ method, cli, script, params }) => {
    if (method === DaemonMethod.EVAL) {
      writeFileSync(file, `\uFEFF${code}`);
      onTestFinished(() => unlinkSync(file));
    }
    const { paths, requests } = await listen((rpc, request) => {
      if (request.method === DaemonMethod.CLI_HELLO) return hello;
      rpc.close();
      return null;
    });
    for (const args of [cli, ["run", script]]) {
      const before = Date.now();
      const result = await runCli([...args, "--timeout", "30s"], { paths, env });
      expect(result.exitCode, result.stdout).toBe(8);
      const error = JSON.parse(result.stderr ?? result.stdout).error;
      expect(error.code).toBe("DISCONNECTED");
      if (method === DaemonMethod.EVAL) expect(error.data.execution).toBe("unknown");
      if (args[0] === "run") {
        expect(error.data.commands).toMatchObject([
          { command: cli[0], status: "failed", code: "DISCONNECTED" },
        ]);
      }
      const sent = requests.splice(0);
      expect(sent.map((request) => request.method)).toEqual([DaemonMethod.CLI_HELLO, method]);
      const query = sent[1]?.params;
      assert(checkSchema(daemonContracts[method].params, query));
      expect(query).toEqual({
        device: "device",
        lock: "lock_test",
        ...params,
        ...(method !== DaemonMethod.FIND && { deadlineMs: expect.any(Number) }),
      });
      if ("deadlineMs" in query) {
        expect(query.deadlineMs).toBeGreaterThanOrEqual(before + 30000);
        expect(query.deadlineMs).toBeLessThanOrEqual(Date.now() + 30000);
      } else expect(sent[1]?.timeoutMs).toBe(30000);
    }
  },
);
