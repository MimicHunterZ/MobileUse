import { DaemonMethod, type JsonValue } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export interface DaemonCommandRequest {
  method: typeof DaemonMethod.DAEMON_STATUS | typeof DaemonMethod.DAEMON_STOP;
  offline: JsonValue;
}

export function parseDaemon(sub: string | undefined): DaemonCommandRequest {
  if (sub === "status") {
    return { method: DaemonMethod.DAEMON_STATUS, offline: { running: false } };
  }
  if (sub === "stop") {
    return { method: DaemonMethod.DAEMON_STOP, offline: { stopping: false, running: false } };
  }
  throw new RpcProtocolError(
    "INVALID_ARGS",
    `Unknown daemon subcommand "${sub ?? ""}": expected status or stop`,
  );
}
