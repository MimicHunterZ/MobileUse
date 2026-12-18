import type {
  DaemonMethod,
  DaemonMethodName,
  DaemonResult as Result,
} from "../../protocol/src/index.ts";

export * from "../../protocol/src/index.ts";
export type DaemonResult<M extends DaemonMethodName> = Result<
  M extends typeof DaemonMethod.DAEMON_STOP ? typeof DaemonMethod.LOCK_LIST : M
>;
