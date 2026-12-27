import {
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import {
  MAX_RPC_TIMEOUT_MS,
  type RpcConnection,
  RpcProtocolError,
} from "@mimichunterz/mobileuse-rpc";

import { bindLogConsumers, type LogConsumer } from "./commands/logs.ts";

export type CallDaemon = ReturnType<typeof bindDaemon>;

export class RequestWrite {
  written = false;

  track<T>(receipt: T, onSent: ((receipt: T) => void) | undefined) {
    return () => {
      this.written = true;
      onSent?.(receipt);
    };
  }
}

// Allow a timeout receipt to arrive after the command deadline, within the RPC timer limit.
export function receiptTimeoutMs(remainingMs: number): number {
  return Math.min(remainingMs + 200, MAX_RPC_TIMEOUT_MS);
}

export function bindDaemon(rpc: RpcConnection) {
  const consumers = bindLogConsumers(rpc);
  return async function callDaemon<M extends DaemonMethodName>(
    method: M,
    params: DaemonParams<NoInfer<M>>,
    timeoutMs: number,
    onSent?: () => void,
    consume?: LogConsumer,
  ): Promise<DaemonResult<M>> {
    const { requestId, response } = rpc.startRequest(method, params, {
      timeoutMs,
      ...(onSent && { onSent }),
    });
    if (consume) consumers.set(requestId, consume);
    const result = await response.finally(() => consumers.delete(requestId));
    if (!matchesDaemonResult(method, params, result)) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Unexpected mobileuse-daemon response for ${method}`,
      );
    }
    return result;
  };
}
