import {
  type DaemonMethodName,
  type DaemonParams,
  type DaemonResult,
  matchesDaemonResult,
} from "@mimichunterz/mobileuse-protocol";
import type { RpcConnection } from "@mimichunterz/mobileuse-rpc";

export async function requestDaemon<M extends DaemonMethodName>(
  rpc: RpcConnection,
  method: M,
  params: DaemonParams<NoInfer<M>>,
): Promise<DaemonResult<M>> {
  const result = await rpc.request(method, params);
  if (!matchesDaemonResult(method, params, result)) {
    throw new Error(`Unexpected daemon result for ${method}`);
  }
  return result;
}
