import {
  DaemonMethod,
  type DaemonMethodName,
  type JsonValue,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export function daemonRequest(sub: string | undefined): {
  method: DaemonMethodName;
  offline: JsonValue;
} {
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
