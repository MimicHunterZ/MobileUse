import {
  type DaemonMethod,
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export interface CallDaemonOptions {
  readonly timeoutMs: number;
  readonly onSent?: () => void;
  readonly signal?: AbortSignal;
}

export type CallMethod = Exclude<DaemonMethodName, typeof DaemonMethod.LOGS>;
export type StartDaemonRequest = ReturnType<typeof bindDaemon>["start"];

export function bindDaemon(rpc: RpcConnection) {
  function start<M extends DaemonMethodName>(
    method: M,
    params: DaemonParams<NoInfer<M>>,
    options: CallDaemonOptions,
  ) {
    const { requestId, response } = rpc.startRequest(method, params, options);
    return {
      requestId,
      response: response.then((result): DaemonResult<M> => {
        if (!matchesDaemonResult(method, params, result)) {
          throw new RpcProtocolError(
            "PROTOCOL_MISMATCH",
            `Unexpected mobileuse-daemon response for ${method}`,
          );
        }
        return result;
      }),
    };
  }

  async function call<M extends CallMethod>(
    method: M,
    params: DaemonParams<NoInfer<M>>,
    options: CallDaemonOptions,
  ): Promise<DaemonResult<M>> {
    return start(method, params, options).response;
  }

  return { start, call };
}
