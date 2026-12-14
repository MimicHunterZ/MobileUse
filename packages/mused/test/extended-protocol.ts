import { DaemonMethod as methods } from "../../protocol/src/index.ts";

export * from "../../protocol/src/index.ts";
export const DaemonMethod = { ...methods, UNHANDLED: "test.unhandled" } as const;
export type DaemonMethodName = (typeof DaemonMethod)[keyof typeof DaemonMethod];
