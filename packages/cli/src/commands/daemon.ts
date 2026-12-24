import { DaemonMethod, type JsonValue } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { environmentCommands } from "../definitions/environment.ts";

export interface DaemonCommandRequest {
  method: typeof DaemonMethod.DAEMON_STATUS | typeof DaemonMethod.DAEMON_STOP;
  offline: JsonValue;
}

export function parseDaemon(sub: string | undefined): DaemonCommandRequest {
  if (sub === "status") {
    return {
      method: DaemonMethod.DAEMON_STATUS,
      offline: environmentCommands["daemon status"].output.offline,
    };
  }
  if (sub === "stop") {
    return {
      method: DaemonMethod.DAEMON_STOP,
      offline: environmentCommands["daemon stop"].output.offline,
    };
  }
  throw new RpcProtocolError(
    "INVALID_ARGS",
    `Unknown daemon subcommand "${sub ?? ""}": expected status or stop`,
  );
}
