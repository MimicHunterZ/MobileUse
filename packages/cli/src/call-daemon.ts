import {
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import { type RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export type CallDaemon = ReturnType<typeof bindDaemon>;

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
      throw new RpcProtocolError("PROTOCOL_MISMATCH", `Unexpected mused response for ${method}`);
    }
    return result;
  };
}
