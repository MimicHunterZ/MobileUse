import { setImmediate } from "node:timers/promises";
import {
  type ErrorCode,
  type EvalResult,
  type InputParams,
  type InputResult,
  stringifyJson,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type ScriptOptions, scriptArgs, scriptOptions } from "../argv.ts";
import { scriptEvalArgs } from "../commands/eval.ts";
import { scriptGestureArgs } from "../commands/input.ts";
import { scriptLogs } from "../commands/logs/script.ts";
import {
  beforeSendFailure,
  type CommandResult,
  CommandSession,
  type RemotePath,
  toProtocolError,
} from "../execute.ts";
import { type Progress, type ScriptRequest, sendToRunner } from "./runner.ts";

type Action = InputParams["action"];
type PointGestureResult = Extract<InputResult, { point: unknown }>;
type InputData<A extends Action> = A extends "key"
  ? Extract<InputResult, { key: string }>
  : A extends "gesture" | "type" | "fill"
    ? Extract<InputResult, { action: A }>
    : A extends "swipe" | "drag"
      ? PointGestureResult & Required<Pick<PointGestureResult, "end">>
      : PointGestureResult & { end?: never };
type CommandData<P extends RemotePath> = P extends Action
  ? InputData<P>
  : Extract<CommandResult, { path: P }>["data"];

function evalReceipt({ thread, target }: EvalResult) {
  return target === undefined ? { thread } : { thread, target };
}

function inputReceipt({ ui, ...receipt }: InputResult) {
  if (!ui) return receipt;
  if (ui.kind === "unavailable") return { ...receipt, ui };
  return { ...receipt, ui: { kind: ui.kind, snapshotId: ui.snapshotId } };
}

export function attachCallSite(error: RpcProtocolError, site: Error): RpcProtocolError {
  if (site.stack) {
    error.stack = site.stack.replace(/^Error/, () => `${error.name}: ${error.message}`);
  }
  return error;
}

export interface CallControl {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

export class Execution {
  private readonly pending = new Set<Promise<void>>();
  private readonly failures = new WeakMap<object, { code: ErrorCode; json: string | undefined }>();
  private readonly session: CommandSession;
  private readonly defaults: ScriptRequest["defaults"];
  private nextIndex = 0;

  constructor({ connection, defaults }: ScriptRequest) {
    this.session = new CommandSession(connection);
    this.defaults = defaults;
  }

  get defaultTimeout(): string {
    return this.defaults.timeout;
  }

  get closedSignal(): AbortSignal {
    return this.session.closedSignal;
  }

  assertOpen(): void {
    this.session.assertOpen();
  }

  validateTreeOptions(options: Record<string, unknown>): void {
    scriptArgs("tree", [], options, this.defaults);
  }

  async track<T>(work: () => Promise<T>): Promise<T> {
    const done = Promise.withResolvers<void>();
    this.pending.add(done.promise);
    try {
      return await work();
    } finally {
      this.pending.delete(done.promise);
      done.resolve();
    }
  }

  async call<P extends RemotePath>(
    path: P,
    operands: readonly string[],
    options: ScriptOptions,
    control?: CallControl,
  ) {
    this.session.assertOpen(path);
    const startedAt = Date.now();
    const index = this.nextIndex++;
    const report = (record: Progress["record"]) => sendToRunner({ index, record });
    report({ command: path, status: "pending" });
    const site = new Error();
    return this.track(async () => {
      let callbackFailed = false;
      try {
        const command = this.parse(path, operands, options);
        const { args } = command;
        const effectiveArgs =
          control?.timeoutMs !== undefined && control.timeoutMs < args.timeoutMs
            ? { ...args, timeoutMs: control.timeoutMs }
            : args;
        const result = await this.session.execute(
          effectiveArgs,
          startedAt,
          (data) => report({ command: path, status: "pending", data }),
          control?.signal,
        );
        if ("failure" in command && command.failure) {
          callbackFailed = true;
          throw command.failure.cause;
        }
        report({
          command: path,
          status: "succeeded",
          ...(result.path === "eval" && { data: evalReceipt(result.data) }),
          ...(result.params && { data: inputReceipt(result.data) }),
          ...((result.path === "lock" || result.path === "unlock") && { data: result.data }),
        });
        return result.data as CommandData<P>;
      } catch (cause) {
        const aborted =
          control?.signal?.aborted &&
          cause === control.signal.reason &&
          !(cause instanceof RpcProtocolError);
        const rpc = callbackFailed || aborted ? undefined : toProtocolError(cause);
        const saved =
          typeof cause === "object" && cause !== null ? this.failures.get(cause) : undefined;
        const code = rpc?.code ?? saved?.code ?? "INTERNAL";
        // Keep the receipt independent of mutable script errors, including their cause.
        const json = rpc?.data ? stringifyJson(rpc.data, false) : saved?.json;
        const details: RpcProtocolError["data"] = json && JSON.parse(json);
        report({ command: path, status: "failed", code, ...(details && { data: details }) });
        if (!rpc) throw cause;
        // A failed handshake or disconnect can reject several calls with the same error.
        const Failure = cause instanceof RpcRemoteError ? RpcRemoteError : RpcProtocolError;
        const error = new Failure(code, rpc.message, details, { cause });
        this.failures.set(error, { code, json });
        throw attachCallSite(error, site);
      }
    });
  }

  private parse(path: RemotePath, operands: readonly string[], options: ScriptOptions) {
    try {
      const flags = scriptOptions(path, options);
      if (path === "gesture") return { args: scriptGestureArgs(flags, this.defaults) };
      if (path === "logs") return scriptLogs(flags, this.defaults);
      const args =
        path === "eval"
          ? scriptEvalArgs(flags, this.defaults)
          : scriptArgs(path, operands, flags, this.defaults);
      if (args.path !== path) throw new Error("Unexpected command path");
      return { args };
    } catch (cause) {
      throw beforeSendFailure(path, cause);
    }
  }

  async drain() {
    do {
      await Promise.all(this.pending);
      // Allow promise continuations and Node's unhandledRejection event to run.
      await setImmediate();
    } while (this.pending.size);
  }

  close() {
    this.session.close();
  }
}
