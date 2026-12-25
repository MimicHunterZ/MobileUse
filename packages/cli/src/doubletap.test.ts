import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMobileUsePaths } from "@mimichunterz/mobileuse-daemon/client";
import { DaemonMethod, type JsonValue, PROTOCOL_VERSION } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished } from "vitest";
import { runCli } from "./index.ts";

async function request(args: string[], receipt: Record<string, JsonValue>) {
  const paths = {
    ...resolveMobileUsePaths(tmpdir()),
    socketPath: join(tmpdir(), `doubletap-${randomUUID().slice(0, 12)}.sock`),
  };
  const requests: unknown[] = [];
  const server = createServer((socket) => {
    const rpc = new RpcConnection(socket);
    rpc.onRequest(({ method, params }) => {
      if (method === DaemonMethod.CLI_HELLO)
        return { protocol: PROTOCOL_VERSION, daemonVersion: "0.1.0" };
      requests.push({ method, params });
      throw new RpcProtocolError("TIMEOUT", "Input deadline exceeded", receipt);
    });
  });
  server.listen(paths.socketPath);
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const result = await runCli(args, { paths, env: {} });
  return { requests, error: JSON.parse(result.stdout).error };
}

const partial = { delivery: "unknown", release: "confirmed", completedTaps: 1 };

it.each([
  { args: ["@12"], target: { ref: 12 }, intervalMs: 100, receipt: partial },
  {
    args: ["20,30", "--interval", "175"],
    target: { x: 20, y: 30 },
    intervalMs: 175,
    receipt: { ...partial, completedTaps: 2 },
  },
])(
  "sends one doubletap for $args and preserves confirmed progress",
  async ({ args, target, intervalMs, receipt }) => {
    const { requests, error } = await request(["doubletap", ...args], receipt);
    expect(error).toMatchObject({ code: "TIMEOUT", data: receipt });
    expect(requests).toMatchObject([
      { method: DaemonMethod.INPUT, params: { action: "doubletap", target, intervalMs } },
    ]);
  },
);

it.each([
  { command: "doubletap", receipt: { ...partial, release: "unknown", completedTaps: 2 } },
  { command: "doubletap", receipt: { delivery: "not_sent", completedTaps: 1 } },
  { command: "tap", receipt: partial },
])("rejects inconsistent $command receipts $receipt", async ({ command, receipt }) => {
  const { error } = await request([command, "@12"], receipt);
  expect(error.code).toBe("PROTOCOL_MISMATCH");
  expect(error.data).toEqual({ delivery: "unknown", release: "unknown" });
});

it("rejects invalid targets and intervals before sending", async () => {
  for (const args of [
    ["doubletap"],
    ["doubletap", "@0"],
    ["doubletap", "1,2", "@1"],
    ["doubletap", "@1", "--duration", "100"],
    ["tap", "@1", "--interval", "100"],
    ["doubletap", "@1", "--interval=10", "--interval=20"],
    ...["0", "-1", "1.5", "100ms", "2147483648"].map((value) => [
      "doubletap",
      "@1",
      "--interval",
      value,
    ]),
  ]) {
    const result = await runCli(args, { env: {} });
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: "INVALID_ARGS",
      data: { delivery: "not_sent" },
    });
  }
});
