import assert from "node:assert/strict";
import { connect, type NetConnectOpts } from "node:net";
import { encodeFrame, FrameDecoder } from "@mimichunterz/mobileuse-rpc";
import type { Json } from "./fixture.ts";
export async function wire(
  address: NetConnectOpts,
  verify: (send: (message: object) => void, read: () => Promise<Json>) => Promise<void>,
) {
  const socket = connect(address);
  socket.setTimeout(10000, () => socket.destroy(new Error("iOS RPC timeout")));
  const decoder = new FrameDecoder();
  async function* messages() {
    for await (const chunk of socket)
      for (const frame of decoder.push(chunk)) yield JSON.parse(frame.toString());
  }
  const stream = messages();
  async function read() {
    const message = await stream.next();
    assert(!message.done);
    return message.value;
  }
  try {
    await verify((message) => socket.write(encodeFrame(JSON.stringify(message))), read);
  } finally {
    socket.destroy();
  }
}
