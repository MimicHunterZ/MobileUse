import { DaemonMethod, type JsonValue } from "@mimichunterz/mobileuse-protocol";
import { environmentCommands } from "../definitions/environment.ts";

export interface DaemonCommandRequest {
  method: typeof DaemonMethod.DAEMON_STATUS | typeof DaemonMethod.DAEMON_STOP;
  offline: JsonValue;
}

export function parseDaemon(path: "daemon status" | "daemon stop"): DaemonCommandRequest {
  return {
    method: path === "daemon status" ? DaemonMethod.DAEMON_STATUS : DaemonMethod.DAEMON_STOP,
    offline: environmentCommands[path].output.offline,
  };
}
