import { duplexPair } from "node:stream";
import { checkSchema, LOGS_DELIVER, LogDeliverySchema } from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { assert, expect, it, onTestFinished } from "vitest";
import { sendLogPacket } from "./query.ts";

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
  expect(await sendLogPacket(peer, { records }, new AbortController().signal)).toBe(ack);
  if (ack) {
    expect(packets).toBeGreaterThan(1);
    expect(received.length).toBe(messages.length);
  } else {
    expect(packets).toBe(1);
  }
  expect(received.every((message, i) => message === messages[i])).toBe(true);
});
