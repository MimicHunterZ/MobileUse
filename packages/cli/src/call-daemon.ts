import {
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

import { bindLogConsumers, type LogSubscription } from "./commands/logs.ts";

export interface CallDaemonOptions {
  readonly timeoutMs: number;
  readonly onSent?: () => void;
  readonly logs?: LogSubscription;
  readonly signal?: AbortSignal;
}

export type CallDaemon = ReturnType<typeof bindDaemon>;

export function bindDaemon(rpc: RpcConnection) {
  const subscribe = bindLogConsumers(rpc);
  return async function callDaemon<M extends DaemonMethodName>(
    method: M,
    params: DaemonParams<NoInfer<M>>,
    options: CallDaemonOptions,
  ): Promise<DaemonResult<M>> {
    const { timeoutMs, onSent, logs, signal } = options;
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
