import { once } from "node:events";
import {
  checkSchema,
  DaemonMethod,
  LOGS_DELIVER,
  type LogDelivery,
  LogsParamsSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it } from "vitest";
import { hello, listen } from "../test/daemon.ts";
import { runCli } from "./index.ts";

const deviceId = "emulator-5554";
async function start() {
  const { paths } = await listen(async (rpc, { id, method, params }, signal) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    if (method === DaemonMethod.LOCK_ACQUIRE)
      throw new RpcProtocolError("DEVICE_BUSY", "already held", { deviceId });
    if (method !== DaemonMethod.LOGS || !checkSchema(LogsParamsSchema, params))
      throw new Error("Expected logs");
    const payload = params.follow
      ? { ready: true }
      : {
          records: [
            { source: "logcat", message: "one" },
            { source: "logcat", message: "two" },
          ],
        };
    await rpc.request(LOGS_DELIVER, { requestId: id, payload }, { signal });
    return {};
  });
  return async (code: string, expectedExit = 1) => {
    const result = await runCli(["run", code], { paths, env: { MOBILEUSE_LOCK: "lock_test" } });
    expect(result.exitCode, result.stdout).toBe(expectedExit);
    return JSON.parse(result.stdout);
  };
}

const record = `await mobileuse.logs({
    onRecord() {
      throw new TypeError("record")
    }
  })`;
const ready = `await mobileuse.logs({
    follow: true, onRecord() {},
    async onReady() {
      await Promise.resolve()
      throw new RangeError("ready")
    }
  })`;
const marker = `const { proxy, revoke } = Proxy.revocable({}, {})
const marker = Object.create(proxy)
  revoke()
  try {
    await mobileuse.logs({ follow: true, onRecord() {}, onReady() { throw marker } })
  } catch (error) {
    if (error === marker) throw new Error("caught original value")
  }`;

it.each([
  ["TypeError", 3, record],
  ["RangeError", 5, ready],
  ["Error", 7, marker],
] as const)("reports the original %s at its callback line", async (name, line, script) => {
  const run = await start();
  expect(await run(script)).toMatchObject({
    ok: false,
    error: {
      code: "INTERNAL",
      data: {
        name,
        line,
        source: "<inline>",
        stack: expect.stringContaining(`<inline>:${line}:`),
        commands: [{ command: "logs", status: "failed", code: "INTERNAL" }],
      },
    },
  });
});

it("preserves the nested lock failure after a callback mutates the error and its cause", async () => {
  const run = await start();
  const nested = `await mobileuse.logs({
    follow: true, onRecord() {},
    async onReady() {
      try { await mobileuse.lock({ device: ${JSON.stringify(deviceId)} }) }
      catch (error) {
        error.code = "INTERNAL"
        error.data.deviceId = error.cause.data.deviceId = "changed"
        throw error
      }
    }
  })`;
  const result = await run(nested);
  expect(result.error.data.commands).toMatchObject(
    ["logs", "lock"].map((command) => ({
      command,
      status: "failed",
      code: "DEVICE_BUSY",
      data: { deviceId },
    })),
  );
});

it.each([
  "await gate.promise",
  "Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 650)",
])("stops a log batch after a callback exceeds the deadline (%s)", async (wait) => {
  const run = await start();
  const script = `
      const gate = Promise.withResolvers()
      let calls = 0
      try {
        await mobileuse.logs({
          timeout: "500ms",
          async onRecord() {
            if (++calls === 1) ${wait}
          }
        })
      } catch (error) {
        gate.resolve()
        await new Promise(resolve => setImmediate(resolve))
        return { code: error.code, calls }
      }`;
  const result = await run(script, 0);
  expect(result).toMatchObject({ ok: true, data: { code: "TIMEOUT", calls: 1 } });
});

it("isolates interleaved log fragments and a timeout during a shared run", async () => {
  const first = Promise.withResolvers<{ id: string; ended: Promise<unknown> }>();
  const replies: unknown[] = [];
  const { paths, requests } = await listen(async (rpc, { method, id, params }, signal) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    if (method === DaemonMethod.INPUT)
      return { deviceId, via: "adb", delivery: "sent", point: { x: 1, y: 2 } };
    if (method !== DaemonMethod.LOGS || !checkSchema(LogsParamsSchema, params))
      throw new Error("Expected logs");

    if (params.tag?.[0] === "short") {
      const ended = once(signal, "abort");
      first.resolve({ id, ended });
      await ended;
      return {};
    }
    const short = await first.promise;
    const send = (requestId: string, payload: LogDelivery["payload"]) =>
      rpc.request(LOGS_DELIVER, { requestId, payload });
    replies.push(await send(id, { ready: true }));
    replies.push(await send(short.id, { messagePart: "first-" }));
    replies.push(await send(id, { messagePart: "second-" }));
    replies.push(await send(short.id, { messagePart: "partial" }));
    replies.push(await send(id, { messagePart: "two-" }));
    await short.ended;
    try {
      replies.push(await send(short.id, { records: [{ source: "logcat", message: "late" }] }));
    } catch (error) {
      if (!(error instanceof RpcProtocolError)) throw error;
      replies.push(error.code);
    }
    replies.push(await send(id, { records: [{ source: "logcat", message: "done" }] }));
    return {};
  });

  const script = `
    const rows = []
    const short = mobileuse.logs({
      tag: "short", follow: true, timeout: "1s", onRecord(row) { rows.push(row.message) }
    }).catch(error => error.code)
    await mobileuse.logs({
      tag: "long", follow: true, timeout: "4s",
      async onReady() { rows.push((await mobileuse.input.tap("1,2")).delivery) },
      onRecord(row) { rows.push(row.message); return false }
    })
    return { short: await short, rows }`;
  const result = await runCli(["run", script], { paths, env: { MOBILEUSE_LOCK: "lock_test" } });
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: true,
    data: { short: "TIMEOUT", rows: ["sent", "second-two-done"] },
  });
  expect(requests).toMatchObject([
    { method: DaemonMethod.CLI_HELLO },
    { method: DaemonMethod.LOGS, params: { lock: "lock_test" } },
    { method: DaemonMethod.LOGS, params: { lock: "lock_test" } },
    { method: DaemonMethod.INPUT, params: { lock: "lock_test", action: "tap" } },
  ]);
  expect(replies).toEqual([true, true, true, true, true, "DISCONNECTED", false]);
});
