import {
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import {
  MAX_RPC_TIMEOUT_MS,
  RPC_RECEIPT_MARGIN_MS,
  type RpcConnection,
  RpcProtocolError,
} from "@mimichunterz/mobileuse-rpc";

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
  return Math.min(remainingMs + RPC_RECEIPT_MARGIN_MS, MAX_RPC_TIMEOUT_MS);
}

export function bindDaemon(rpc: RpcConnection) {
  return async function callDaemon<M extends DaemonMethodName>(
    method: M,
    params: DaemonParams<NoInfer<M>>,
    timeoutMs: number,
    onSent?: () => void,
  ): Promise<DaemonResult<M>> {
    const result = await rpc.request(method, params, {
      timeoutMs,
      ...(onSent && { onSent }),
    });
    if (!matchesDaemonResult(method, params, result)) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Unexpected mobileuse-daemon response for ${method}`,
      );
    }
    return result;
  };
}
