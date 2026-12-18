import {
  daemonContracts as contracts,
  DaemonMethod as methods,
  type DaemonParams as Params,
  type DaemonResult as Result,
} from "../../protocol/src/index.ts";

export * from "../../protocol/src/index.ts";
export const DaemonMethod = { ...methods, UNHANDLED: "test.unhandled" } as const;
export type DaemonMethodName = (typeof DaemonMethod)[keyof typeof DaemonMethod];
export const daemonContracts = {
  ...contracts,
  [DaemonMethod.UNHANDLED]: contracts[methods.DAEMON_STOP],
};
type Original<M> = M extends typeof DaemonMethod.UNHANDLED ? typeof methods.DAEMON_STOP : M;
export type DaemonParams<M extends DaemonMethodName> = Params<Original<M>>;
export type DaemonResult<M extends DaemonMethodName> = Result<Original<M>>;
