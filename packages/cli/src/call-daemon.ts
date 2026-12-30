import {
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

import { bindLogConsumers, type LogSubscription } from "./commands/logs.ts";

export type CallDaemon = ReturnType<typeof bindDaemon>;

export function bindDaemon(rpc: RpcConnection) {
  const subscribe = bindLogConsumers(rpc);
  return async function callDaemon<M extends DaemonMethodName>(
    method: M,
    params: DaemonParams<NoInfer<M>>,
    timeoutMs: number,
    onSent?: () => void,
    logs?: LogSubscription,
    signal?: AbortSignal,
  ): Promise<DaemonResult<M>> {
    const { requestId, response } = rpc.startRequest(method, params, {
      timeoutMs,
      ...(onSent && { onSent }),
      ...(signal && { signal }),
    });
    const unsubscribe = logs && subscribe(requestId, logs);
    const result = await response.finally(unsubscribe);
    if (!matchesDaemonResult(method, params, result)) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Unexpected mobileuse-daemon response for ${method}`,
      );
    }
    return result;
  };
}
