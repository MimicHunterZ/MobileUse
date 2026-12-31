import {
  checkSchema,
  LOGS_DELIVER,
  type LogDelivery,
  type LogDeliveryResult,
  LogDeliveryResultSchema,
  type LogPayload,
  MAX_FRAME_BYTES,
} from "@mimichunterz/mobileuse-protocol";
import { FrameTooLargeError, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { RequestContext } from "../request.ts";

type Destination = Pick<RequestContext, "connection" | "requestId">;

// A single console line can exceed a frame. Allow six bytes per escaped code unit plus metadata.
const block = Math.floor(MAX_FRAME_BYTES / 8);

export async function deliverLogs(
  destination: Destination,
  payload: LogPayload,
  signal: AbortSignal,
): Promise<LogDeliveryResult> {
  if ("ready" in payload || payload.records.every((row) => row.message.length <= block))
    return sendLogPacket(destination, payload, signal);
  for (const record of payload.records) {
    let message = record.message;
    while (message.length > block) {
      if (!(await sendLogPacket(destination, { messagePart: message.slice(0, block) }, signal)))
        return false;
      message = message.slice(block);
    }
    if (!(await sendLogPacket(destination, { records: [{ ...record, message }] }, signal)))
      return false;
  }
  return true;
}

async function sendLogPacket(
  peer: Destination,
  payload: LogDelivery["payload"],
  signal: AbortSignal,
): Promise<LogDeliveryResult> {
  signal.throwIfAborted();
  let request: ReturnType<Destination["connection"]["startRequest"]>;
  try {
    request = peer.connection.startRequest(
      LOGS_DELIVER,
      { requestId: peer.requestId, payload },
      { signal, timeoutMs: 0 },
    );
  } catch (error) {
    // RPC rejects an oversized frame before writing it. Never retry a sent request.
    if (
      !(error instanceof FrameTooLargeError) ||
      !("records" in payload) ||
      payload.records.length < 2
    )
      throw error;
    const { records } = payload;
    const mid = Math.floor(records.length / 2);
    if (!(await sendLogPacket(peer, { records: records.slice(0, mid) }, signal))) return false;
    return sendLogPacket(peer, { records: records.slice(mid) }, signal);
  }
  const ack = await request.response;
  signal.throwIfAborted();
  if (!checkSchema(LogDeliveryResultSchema, ack))
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log acknowledgement");
  return ack;
}
