import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { DaemonMethod } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { beforeEach, expect, it, vi } from "vitest";

const { connectToDaemon, request, close } = vi.hoisted(() => ({
  connectToDaemon: vi.fn(),
  request: vi.fn(),
  close: vi.fn(),
}));
vi.mock("./daemon-client.ts", () => ({ connectToDaemon }));

beforeEach(() => {
  connectToDaemon.mockReset();
  request.mockReset();
  close.mockReset();
});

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
    expect(connectToDaemon).not.toHaveBeenCalled();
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

it.each([
  {
    args: ["tap", "12,34"],
    params: { action: "tap", target: { x: 12, y: 34 } },
    receipt: {},
  },
  {
    args: ["longpress", "@42"],
    params: { action: "longpress", target: { ref: 42 }, durationMs: 1000 },
    receipt: { snapshotId: "snap_01", target: "@42" },
  },
  {
    args: ["swipe", "up", "--distance", "0.35"],
    params: { action: "swipe", target: "center", direction: "up", durationMs: 300, distance: 0.35 },
    receipt: { end: { x: 12, y: 4 } },
  },
  {
    args: ["swipe", "12,34", "12,4", "--duration", "400"],
    params: { action: "swipe", target: { x: 12, y: 34 }, end: { x: 12, y: 4 }, durationMs: 400 },
    receipt: { end: { x: 12, y: 4 } },
  },
])("dispatches $args and preserves its receipt", async ({ args, params, receipt }) => {
  const { runCli } = await import("./index.ts");
  const data = {
    deviceId: "dev",
    via: "adb",
    delivery: "sent",
    point: { x: 12, y: 34 },
    ...receipt,
  };
  request.mockResolvedValueOnce(structuredClone(data));
  connectToDaemon.mockResolvedValueOnce({ request, close });

  const result = await runCli([...args, "--app", "demo"], {
    env: { MUSE_DEVICE: "dev", MUSE_LOCK: "lock_demo" },
  });
  expect(request).toHaveBeenCalledExactlyOnceWith(
    DaemonMethod.INPUT,
    { ...params, device: "dev", lock: "lock_demo", app: "demo", deadlineMs: expect.any(Number) },
    { timeoutMs: expect.any(Number) },
  );
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, command: args[0], data });
  expect(close).toHaveBeenCalledOnce();
});

it("preserves input error receipts before and after requesting the daemon", async () => {
  const { runCli } = await import("./index.ts");
  const unknown = { delivery: "unknown", release: "unknown" };

  connectToDaemon.mockRejectedValueOnce(new RpcProtocolError("DISCONNECTED", "No daemon"));
  connectToDaemon.mockResolvedValue({ request, close });
  request.mockRejectedValueOnce(new RpcProtocolError("DISCONNECTED", "Connection lost"));
  request.mockRejectedValueOnce(
    new RpcProtocolError("TIMEOUT", "Input interrupted", { ...unknown, release: "confirmed" }),
  );
  // A tap receipt passes the schema but does not confirm the swipe endpoint.
  request.mockResolvedValueOnce({
    deviceId: "dev",
    via: "adb",
    delivery: "sent",
    point: { x: 12, y: 34 },
  });

  for (const [exitCode, code, data] of [
    [8, "DISCONNECTED", { delivery: "not_sent" }],
    [8, "DISCONNECTED", unknown],
    [7, "TIMEOUT", { ...unknown, release: "confirmed" }],
    [6, "PROTOCOL_MISMATCH", unknown],
  ] as const) {
    const result = await runCli(["swipe", "up"], { env: {} });
    expect(result.exitCode).toBe(exitCode);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      command: "swipe",
      error: { code, data },
    });
  }
  expect(request).toHaveBeenCalledTimes(3);
});
