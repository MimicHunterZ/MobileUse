import { DaemonMethod as methods } from "../../protocol/dist/index.mjs";

export * from "../../protocol/dist/index.mjs";
export const DaemonMethod = { ...methods, UNHANDLED: "test.unhandled" } as const;
export type DaemonMethodName = (typeof DaemonMethod)[keyof typeof DaemonMethod];
