import type {
  AppsListParams,
  EvalParams,
  FindParams,
  InputParams,
  LocateParams,
  LockAcquireParams,
  LockReleaseParams,
} from "@mimichunterz/mobileuse-protocol";
import type { Execution } from "./execution.ts";
import { snapshot, type TreeOptions } from "./snapshot.ts";

type EvalOptions = Omit<EvalParams, "code" | "file" | "deadlineMs"> & { timeout?: string } & (
    | { code: string; file?: never }
    | { file: string; code?: never }
  );

type InputTarget = string | { x: number; y: number };
type InputOptions = Pick<InputParams, "device" | "app" | "lock"> & { timeout?: string };

function inputOperand(target: InputTarget) {
  if (typeof target === "string") return target;
  if (typeof target?.x !== "number" || typeof target.y !== "number") return "";
  if (Object.keys(target).some((key) => key !== "x" && key !== "y")) return "";
  return `${target.x},${target.y}`;
}

export function createMuse(execution: Execution) {
  return {
    tree: (options: TreeOptions = {}) => snapshot(execution, options),
    find: (criteria: FindParams) => execution.call("find", [], criteria),
    locate: (ref: string, options: Omit<LocateParams, "ref"> = {}) =>
      execution.call("locate", [ref], options),
    eval: (options: EvalOptions) => execution.call("eval", [], options),
    input: {
      tap: (target: InputTarget, options: InputOptions = {}) =>
        execution.call("tap", [inputOperand(target)], options),
    },
    devices: () => execution.call("devices", [], {}),
    apps: (options: AppsListParams = {}) => execution.call("apps", [], options),
    lock: (options: LockAcquireParams = {}) => execution.call("lock", [], options),
    locks: () => execution.call("locks", [], {}),
    unlock: (options: LockReleaseParams = {}) => execution.call("unlock", [], options),
  };
}

export type Muse = ReturnType<typeof createMuse>;
