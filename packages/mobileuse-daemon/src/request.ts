import type { RpcConnection, RpcReplyOptions } from "@mimichunterz/mobileuse-rpc";

export interface RequestContext {
  requestId: string;
  timeoutMs: number;
  signal: AbortSignal;
  reply: RpcReplyOptions;
  connection: Pick<RpcConnection, "startRequest">;
}
