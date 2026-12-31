import { duplexPair } from "node:stream";
import { checkSchema, LOGS_DELIVER, LogDeliverySchema } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { assert, expect, it, onTestFinished, vi } from "vitest";
import { deliverLogs } from "./delivery.ts";

it.each([true, false])("splits oversized log batches in order with ack=%s", async (ack) => {
  const [a, b] = duplexPair();
  const connection = new RpcConnection(a, { maxFrameBytes: 1024 });
  const consumer = new RpcConnection(b, { maxFrameBytes: 1024 });
  onTestFinished(() => {
    connection.close();
    consumer.close();
  });
  const messages = ["\u0001".repeat(128), ...Array.from({ length: 15 }, (_, i) => String(i))];
  const records = messages.map((message) => ({ source: "stdout" as const, message }));
  const received: string[] = [];
  let packets = 0;
  consumer.onRequest(({ method, params }) => {
    assert(method === LOGS_DELIVER && checkSchema(LogDeliverySchema, params));
    assert("records" in params.payload);
    packets++;
    for (const row of params.payload.records) received.push(row.message);
    return ack;
  });
  const peer = { connection, requestId: "logs" };
  expect(await deliverLogs(peer, { records }, new AbortController().signal)).toBe(ack);
  if (ack) {
    expect(packets).toBeGreaterThan(1);
    expect(received.length).toBe(messages.length);
  } else {
    expect(packets).toBe(1);
  }
  expect(received.every((message, i) => message === messages[i])).toBe(true);
});

it.each([true, false])("respects ack=%s on a console line split between frames", async (ack) => {
  const message = "x".repeat(2_100_000);
  const fragments: string[] = [];
  const complete: string[] = [];
  const connection = {
    startRequest(method: string, params: unknown) {
      assert(method === LOGS_DELIVER && checkSchema(LogDeliverySchema, params));
      expect(params.requestId).toBe("original");
      const { payload } = params;
      if ("messagePart" in payload) fragments.push(payload.messagePart);
      else if ("records" in payload) for (const row of payload.records) complete.push(row.message);
      return { requestId: "reverse", response: Promise.resolve(ack) };
    },
  };
  const records = [{ source: "stdout" as const, message }];
  const peer = { connection, requestId: "original" };
  expect(await deliverLogs(peer, { records }, new AbortController().signal)).toBe(ack);
  expect(fragments.length).toBeGreaterThan(0);
  expect(complete).toHaveLength(ack ? 1 : 0);
  if (ack) expect([...fragments, ...complete].join("")).toBe(message);
});

it("rejects a non-boolean acknowledgement without replaying the batch", async () => {
  const startRequest = vi.fn(() => ({ requestId: "reverse", response: Promise.resolve("true") }));
  const peer = { connection: { startRequest }, requestId: "original" };
  const records = ["one", "two"].map((message) => ({ source: "stdout" as const, message }));
  await expect(deliverLogs(peer, { records }, new AbortController().signal)).rejects.toMatchObject({
    code: "PROTOCOL_MISMATCH",
  });
  expect(startRequest).toHaveBeenCalledTimes(1);
});
