import type {
  AppsListParams,
  DeviceKey,
  EvalParams,
  FindParams,
  GestureDirections,
  InputParams,
  LocateParams,
  LockAcquireParams,
  LockReleaseParams,
} from "@mimichunterz/mobileuse-protocol";
import type { commands } from "../definitions/runtime.ts";
import type { RemotePath } from "../execute.ts";
import type { Execution } from "./execution.ts";
import { snapshot, type TreeOptions } from "./snapshot.ts";

type InputPath = Extract<(typeof commands)[RemotePath]["output"], { format: "input" }>["result"];
type ScriptCommand = (...args: never) => Promise<unknown>;
type ScriptApi = Record<Exclude<RemotePath, InputPath>, ScriptCommand> & {
  input: Record<InputPath, ScriptCommand>;
};

type EvalOptions = Omit<EvalParams, "code" | "file" | "deadlineMs"> & { timeout?: string } & (
    | { code: string; file?: never }
    | { file: string; code?: never }
  );

type InputTarget = string | { x: number; y: number };
type InputOptions = Pick<InputParams, "device" | "app" | "lock"> & { timeout?: string };

type Direction = (typeof GestureDirections)[number];
type MoveOptions = InputOptions & { duration?: number; distance?: number };
type DragOptions = MoveOptions & { hold?: number; pause?: number };
type SwipeArgs =
  | [direction: Direction, options?: MoveOptions]
  | [start: InputTarget, end: InputTarget, options?: MoveOptions];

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
      doubletap: (target: InputTarget, options: InputOptions & { interval?: number } = {}) =>
        execution.call("doubletap", [inputOperand(target)], options),
      longpress: (target: InputTarget, options: InputOptions & { duration?: number } = {}) =>
        execution.call("longpress", [inputOperand(target)], options),
      swipe: (...args: SwipeArgs) => {
        const [start, end = {}, options = {}] = args;
        if (typeof end === "string" || (end && typeof end === "object" && "x" in end))
          return execution.call("swipe", [inputOperand(start), inputOperand(end)], options);
        return execution.call("swipe", args.length <= 2 ? [inputOperand(start)] : [], end);
      },
      drag: (start: InputTarget, end: InputTarget, options: DragOptions = {}) =>
        execution.call("drag", [inputOperand(start), inputOperand(end)], options),
      key: (key: DeviceKey, options: InputOptions = {}) => execution.call("key", [key], options),
    },
    devices: () => execution.call("devices", [], {}),
    apps: (options: AppsListParams = {}) => execution.call("apps", [], options),
    lock: (options: LockAcquireParams = {}) => execution.call("lock", [], options),
    locks: () => execution.call("locks", [], {}),
    unlock: (options: LockReleaseParams = {}) => execution.call("unlock", [], options),
  } satisfies ScriptApi;
}

export type Muse = ReturnType<typeof createMuse>;
