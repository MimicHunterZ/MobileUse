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

type Options<T> = [options?: T | undefined];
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
    tree: (...args: Options<TreeOptions>) => snapshot(execution, args),
    find: (...args: [criteria: FindParams]) => execution.call("find", [], args),
    locate: (ref: string, ...args: Options<Omit<LocateParams, "ref">>) =>
      execution.call("locate", [ref], args),
    eval: (...args: [options: EvalOptions]) => execution.call("eval", [], args),
    input: {
      tap: (target: InputTarget, ...args: Options<InputOptions>) =>
        execution.call("tap", [inputOperand(target)], args),
      doubletap: (target: InputTarget, ...args: Options<InputOptions & { interval?: number }>) =>
        execution.call("doubletap", [inputOperand(target)], args),
      longpress: (target: InputTarget, ...args: Options<InputOptions & { duration?: number }>) =>
        execution.call("longpress", [inputOperand(target)], args),
      swipe: (...args: SwipeArgs) => {
        const [start, end, ...options] = args;
        if (typeof end === "string" || (end && typeof end === "object" && "x" in end))
          return execution.call("swipe", [inputOperand(start), inputOperand(end)], options);
        return execution.call("swipe", [inputOperand(start)], [end, ...options]);
      },
      drag: (start: InputTarget, end: InputTarget, ...args: Options<DragOptions>) =>
        execution.call("drag", [inputOperand(start), inputOperand(end)], args),
      key: (key: DeviceKey, ...args: Options<InputOptions>) => execution.call("key", [key], args),
    },
    devices: (...args: []) => execution.call("devices", args, []),
    apps: (...args: Options<AppsListParams>) => execution.call("apps", [], args),
    lock: (...args: Options<LockAcquireParams>) => execution.call("lock", [], args),
    locks: (...args: []) => execution.call("locks", args, []),
    unlock: (...args: Options<LockReleaseParams>) => execution.call("unlock", [], args),
  } satisfies ScriptApi;
}

export type Muse = ReturnType<typeof createMuse>;
