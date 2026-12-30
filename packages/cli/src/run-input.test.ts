import { DaemonMethod, type JsonValue } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it } from "vitest";
import { hello, listen } from "../test/daemon.ts";
import { runCli } from "./index.ts";

it("sends editor commands in order and preserves SDK receipts without the text argument", async () => {
  const sent = { deviceId: "dev", via: "sdk", delivery: "sent" };
  const ui = { kind: "full", snapshotId: "s1", snapshotPath: "tree.json", text: "tree:" };
  const { paths, requests } = await listen((_, { method, params }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    const { action } = params ?? {};
    if (action === "key")
      throw new RpcProtocolError("TIMEOUT", "interrupted", { delivery: "unknown" });
    return { ...sent, action: action ?? null, ui };
  });
  const script = `
    await mobileuse.input.fill("")
    await mobileuse.input.type("--help 中\\n👨‍👧", { app: "other" })
    return await mobileuse.input.key("action")
  `;
  const result = await runCli(["run", script, "--app", "demo"], {
    paths,
    env: { MOBILEUSE_LOCK: "lock" },
  });
  expect(result.exitCode, result.stdout).toBe(7);
  const defaults = { lock: "lock", format: "json", app: "demo", deadlineMs: expect.any(Number) };
  expect(requests.slice(1).map(({ params }) => params)).toEqual([
    { ...defaults, action: "fill", text: "" },
    { ...defaults, action: "type", app: "other", text: "--help 中\n👨‍👧" },
    { ...defaults, action: "key", key: "action" },
  ]);
  expect(JSON.parse(result.stdout).error.data.commands).toEqual([
    ...["fill", "type"].map((action) => ({
      command: action,
      status: "succeeded",
      data: { ...sent, action, ui: { kind: "full", snapshotId: "s1" } },
    })),
    { command: "key", status: "failed", code: "TIMEOUT", data: { delivery: "unknown" } },
  ]);
});

it("rejects missing, non-string and targeted script text before connecting", async () => {
  const { paths, requests } = await listen(() => null);
  const script = `
    const {type, fill} = mobileuse.input
    const calls = [
      () => type(""), () => type("@12", "文字"), () => type(12),
      () => fill(), () => fill(null), () => fill("@12", "文字")
    ]
    const errors = []
    for (const call of calls) {
      try { await call() }
      catch (error) { errors.push({ code: error.code, ...error.data }) }
    }
    return errors
  `;
  const result = await runCli(["run", script], { paths, env: {} });
  expect(JSON.parse(result.stdout).data).toEqual(
    Array(6).fill({ code: "INVALID_ARGS", delivery: "not_sent" }),
  );
  expect(requests).toEqual([]);
});

it("maps script gesture arguments to the wire and retains confirmed partial progress", async () => {
  const point = { x: 12, y: 34 },
    end = { x: 70, y: 90 };
  const ui = { kind: "full", snapshotId: "snap_01", snapshotPath: "tree.json", text: "tree:" };
  const sent = { deviceId: "dev", via: "adb", delivery: "sent", point, ui };
  const partial = { delivery: "unknown", release: "confirmed", completedTaps: 1 };
  const replies: JsonValue[] = [
    { ...sent, target: "@12" },
    sent,
    { ...sent, end },
    { ...sent, end: point, point: end },
    { ...sent, target: "@12", end },
    { ...sent, end },
    { ...sent, target: "@12", endTarget: "@25", end },
    { ...sent, endTarget: "@25", end },
    { ...sent, target: "@12", end },
    { ...sent, target: "@12" },
    sent,
  ];
  let index = 0;
  const { paths, requests } = await listen((_, req) => {
    if (req.method === DaemonMethod.CLI_HELLO) return hello;
    const reply = replies[index++];
    if (reply) return reply;
    throw new RpcProtocolError("TIMEOUT", "interrupted", partial);
  });
  const script = `
    const g = mobileuse.input
    const {point} = await g.longpress("@12")
    await g.longpress(point, { duration: 800 })
    const {end} = await g.swipe(point, "right", { distance: 0.25 })
    await g.swipe(end, point, { duration: 400 })
    await g.swipe("@12", "up")
    await g.swipe("up", { distance: 120 })
    const held = await g.drag("@12", "@25", { hold: 800, duration: 400, pause: 300 })
    await g.drag(held.point, "@25")
    await g.drag("@12", "down", { distance: 120 })
    const first = await g.doubletap("@12")
    await g.doubletap(first.point, { interval: 600 })
    await g.doubletap("@12", { interval: 3000, timeout: "1500ms" })`;
  const result = await runCli(["run", script, "--app", "demo"], {
    paths,
    env: { MOBILEUSE_LOCK: "lock_demo" },
  });
  expect(result.exitCode, result.stdout).toBe(7);
  const commands = JSON.parse(result.stdout).error.data.commands;
  expect(commands).toHaveLength(12);
  expect(commands[6]).toMatchObject({
    command: "drag",
    status: "succeeded",
    data: { target: "@12", endTarget: "@25", point, end },
  });
  expect(commands[11]).toEqual({
    command: "doubletap",
    status: "failed",
    code: "TIMEOUT",
    data: partial,
  });
  expect(requests.map((r) => r.method)).toEqual([
    DaemonMethod.CLI_HELLO,
    ...Array(12).fill(DaemonMethod.INPUT),
  ]);
  const target = { ref: 12 };
  expect(requests.slice(1).map((r) => r.params)).toMatchObject([
    { action: "longpress", target, durationMs: 1000 },
    { action: "longpress", target: point, durationMs: 800 },
    { action: "swipe", target: point, direction: "right", distance: 0.25, durationMs: 300 },
    { action: "swipe", target: end, end: point, durationMs: 400 },
    { action: "swipe", target, direction: "up" },
    { action: "swipe", target: "center", direction: "up", distance: 120 },
    { action: "drag", target, end: { ref: 25 }, holdMs: 800, durationMs: 400, pauseMs: 300 },
    { action: "drag", target: point, end: { ref: 25 }, holdMs: 0, durationMs: 300, pauseMs: 0 },
    { action: "drag", target, direction: "down", distance: 120 },
    { action: "doubletap", target, intervalMs: 100 },
    { action: "doubletap", target: point, intervalMs: 600 },
    { action: "doubletap", target, intervalMs: 3000 },
  ]);
});

it.each(["adb", "dtuhid"] as const)(
  "returns a sent %s tap when its UI observation could not be saved",
  async (via) => {
    const point = { x: 21, y: 32 };
    const receipt = {
      deviceId: "dev",
      via,
      delivery: "sent",
      point,
      ui: { kind: "unavailable", code: "INTERNAL", message: "write failed" },
    };
    const { paths, requests } = await listen((_, { method }) =>
      method === DaemonMethod.CLI_HELLO ? hello : receipt,
    );
    const result = await runCli(
      ["run", "return await mobileuse.input.tap({ x: 21, y: 32 })", "--app", "demo"],
      {
        paths,
        env: { MOBILEUSE_LOCK: "lock_demo" },
      },
    );
    expect(result.exitCode, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, data: receipt });
    expect(requests.slice(1)).toMatchObject([
      { method: DaemonMethod.INPUT, params: { action: "tap", target: point, app: "demo" } },
    ]);
  },
);
