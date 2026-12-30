import { isProxy } from "node:util/types";
import type {
  AppsListParams,
  EvalParams,
  FindParams,
  GestureDirections,
  GestureTracks,
  InputParams,
  LocateParams,
  LockAcquireParams,
  LockReleaseParams,
  LogRecord,
  LogsParams,
  TreeGetParams,
} from "@mimichunterz/mobileuse-protocol";
import type { commands } from "../definitions/runtime.ts";
import type { RemotePath } from "../execute.ts";
import type { Execution } from "./execution.ts";
import { type Snapshot, snapshot } from "./snapshot.ts";
import { type WaitForOptions, waitFor } from "./wait-for.ts";

type InputPath = Extract<(typeof commands)[RemotePath]["output"], { format: "input" }>["result"];
type ScriptCommand = (...args: never) => Promise<unknown>;
type ScriptApi = Record<Exclude<RemotePath, InputPath>, ScriptCommand> & {
  waitFor: ScriptCommand;
  input: Record<InputPath, ScriptCommand>;
};

type WithTimeout<T> = T & { timeout?: string };
type Options<T> = [options?: WithTimeout<T> | undefined];
type LogOptions = {
  [K in keyof Omit<LogsParams, "deadlineMs" | "sinceMs">]: NonNullable<
    LogsParams[K]
  > extends (infer V)[]
    ? V | readonly V[]
    : LogsParams[K];
} & {
  since?: string | readonly string[];
  onRecord: (row: LogRecord) => unknown;
  onReady?: () => unknown;
};
type TreeOptions = Pick<TreeGetParams, "device" | "app" | "lock"> & { ref?: string };
type EvalOptions = WithTimeout<Omit<EvalParams, "code" | "file" | "deadlineMs">> &
  ({ code: string; file?: never } | { file: string; code?: never });

type InputTarget = string | { x: number; y: number };
type InputOptions = Pick<InputParams, "device" | "app" | "lock">;

type Direction = (typeof GestureDirections)[number];
type GestureOptions = InputOptions & {
  target?: string;
  tracks: GestureTracks;
  end?: Extract<InputParams, { action: "gesture" }>["endAction"];
};
type MoveOptions = InputOptions & { duration?: number; distance?: number };
type DragOptions = MoveOptions & { hold?: number; pause?: number };
type SwipeArgs =
  | [direction: Direction, ...Options<MoveOptions>]
  | [start: InputTarget, end: InputTarget, ...Options<MoveOptions>];

function inputOperand(target: InputTarget) {
  if (typeof target === "string") return target;
  if (typeof target?.x !== "number" || typeof target.y !== "number") return "";
  if (Object.keys(target).some((key) => key !== "x" && key !== "y")) return "";
  return `${target.x},${target.y}`;
}

export function createMobileUse(execution: Execution) {
  return {
    logs: (...args: [options: WithTimeout<LogOptions>]) => execution.call("logs", [], args),
    tree: (...args: Options<TreeOptions>) => snapshot(execution, args),
    waitFor: <T>(
      ...args: [resolve: (snapshot: Snapshot) => T, options?: WaitForOptions | undefined]
    ) => waitFor(execution, args),
    find: (...args: [criteria: WithTimeout<FindParams>]) => execution.call("find", [], args),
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
        if (
          typeof end === "string" ||
          (end && typeof end === "object" && !isProxy(end) && "x" in end)
        )
          return execution.call("swipe", [inputOperand(start), inputOperand(end)], options);
        return execution.call("swipe", [inputOperand(start)], [end, ...options]);
      },
      drag: (start: InputTarget, end: InputTarget, ...args: Options<DragOptions>) =>
        execution.call("drag", [inputOperand(start), inputOperand(end)], args),
      gesture: (...args: [options: WithTimeout<GestureOptions>]) =>
        execution.call("gesture", [], args),
      type: (text: string, ...args: Options<InputOptions>) => execution.call("type", [text], args),
      fill: (text: string, ...args: Options<InputOptions>) => execution.call("fill", [text], args),
      key: (key: Extract<InputParams, { action: "key" }>["key"], ...args: Options<InputOptions>) =>
        execution.call("key", [key], args),
    },
    devices: (...args: []) => execution.call("devices", args, []),
    apps: (...args: Options<AppsListParams>) => execution.call("apps", [], args),
    lock: (...args: Options<LockAcquireParams>) => execution.call("lock", [], args),
    locks: (...args: []) => execution.call("locks", args, []),
    unlock: (...args: Options<LockReleaseParams>) => execution.call("unlock", [], args),
  } satisfies ScriptApi;
}

export type MobileUse = ReturnType<typeof createMobileUse>;
