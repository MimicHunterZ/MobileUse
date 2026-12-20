import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { ConnectedApp } from "../session/registry.ts";

export interface EvalControl {
  deadline: number;
  signal: AbortSignal;
  timeoutError: RpcProtocolError;
  isCurrentApp: () => boolean;
  onSent: () => void;
}

export function sessionClosedError(bound: boolean, message: string): RpcProtocolError {
  return new RpcProtocolError(bound ? "STALE_REF" : "DISCONNECTED", message);
}

export function throwIfEvalSessionClosed(
  app: ConnectedApp,
  signal: AbortSignal,
  message: string,
): void {
  signal.throwIfAborted();
  if (app.connection.isClosed) {
    throw new RpcProtocolError("DISCONNECTED", message);
  }
}
