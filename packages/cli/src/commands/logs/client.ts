import {
  checkSchema,
  DaemonMethod,
  type LogDeliveryResult,
  LogDeliverySchema,
  type LogPayload,
  type LogsParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { StartDaemonRequest } from "../../call-daemon.ts";

export type LogConsumer = (
  payload: LogPayload,
  checkActive: () => void,
) => Promise<LogDeliveryResult>;

export function bindLogs(start: StartDaemonRequest) {
  const consumers = new Map<string, { consume: LogConsumer; deadlineMs: number; prefix: string }>();

  async function request(params: LogsParams, timeoutMs: number, consume: LogConsumer) {
    const { requestId, response } = start(DaemonMethod.LOGS, params, { timeoutMs });
    consumers.set(requestId, { consume, deadlineMs: params.deadlineMs, prefix: "" });
    try {
      return await response;
    } finally {
      consumers.delete(requestId);
    }
  }

  async function deliver(params: unknown, signal: AbortSignal): Promise<LogDeliveryResult> {
    if (!checkSchema(LogDeliverySchema, params))
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid log delivery");
    const { requestId, payload } = params;
    const checkActive = () => {
      signal.throwIfAborted();
      const stream = consumers.get(requestId);
      if (!stream) throw new RpcProtocolError("DISCONNECTED", "Log request ended");
      if (Date.now() >= stream.deadlineMs) throw new RpcProtocolError("TIMEOUT", "Logs timed out");
      return stream;
    };
    const stream = checkActive();
    if ("messagePart" in payload) {
      stream.prefix += payload.messagePart;
      return true;
    }
    if (stream.prefix) {
      if (!("records" in payload) || payload.records.length !== 1 || !payload.records[0])
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Missing log continuation");
      payload.records[0].message = stream.prefix + payload.records[0].message;
      stream.prefix = "";
    }
    return stream.consume(payload, checkActive);
  }

  return { request, deliver };
}
