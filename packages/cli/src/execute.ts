import {
  DaemonMethod,
  type DaemonMethodName,
  type DaemonParams,
  type EvalErrorData,
  type InputErrorData,
  type InputParams,
  isEditorInput,
  matchesEvalError,
  matchesInputError,
} from "@mimichunterz/mobileuse-protocol";
import {
  MAX_RPC_TIMEOUT_MS,
  RpcCancelledError,
  RpcProtocolError,
  RpcRemoteError,
} from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "./argv.ts";
import { parseEval } from "./commands/eval.ts";
import { parseFind } from "./commands/find.ts";
import { parseInput } from "./commands/input.ts";
import { type LogConsumer, parseLogs } from "./commands/logs.ts";
import { connectOrStartDaemon, type DaemonClient } from "./daemon-client.ts";
import { inputActions } from "./definitions/runtime.ts";

export type RemotePath = Exclude<
  CommandArgs["path"],
  "daemon status" | "daemon stop" | "skill install" | "setup android" | "run"
>;
export type ConnectionOptions = NonNullable<Parameters<typeof connectOrStartDaemon>[0]>;

export function toProtocolError(err: unknown): RpcProtocolError {
  return err instanceof RpcProtocolError
    ? err
    : new RpcProtocolError("INTERNAL", err instanceof Error ? err.message : String(err));
}

export function beforeSendFailure(path: string, err: unknown) {
  const error = toProtocolError(err);
  if (path === "eval")
    return new RpcProtocolError(error.code, error.message, { execution: "not_started" });
  if (inputActions.has(path))
    return new RpcProtocolError(error.code, error.message, { delivery: "not_sent" });
  return error;
}

function receiptTimeout(deadlineMs: number, command: "Input" | "Eval") {
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", `${command} deadline exceeded`);
  // Allow the daemon's timeout receipt to arrive before the RPC timer fires.
  return Math.min(remaining + 200, MAX_RPC_TIMEOUT_MS);
}

export function raceSignal<T>(promise: PromiseLike<T>, signal: AbortSignal): Promise<T> {
  const wrapped = Promise.resolve(promise);
  if (signal.aborted) {
    void wrapped.catch(() => {});
    return Promise.reject(signal.reason);
  }
  const raced = Promise.withResolvers<T>();
  const onAbort = () => raced.reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  wrapped.then(
    (value) => {
      signal.removeEventListener("abort", onAbort);
      raced.resolve(value);
    },
    (error) => {
      signal.removeEventListener("abort", onAbort);
      raced.reject(error);
    },
  );
  return raced.promise;
}

export class CommandSession {
  private readonly options: ConnectionOptions;
  private connection?: Promise<DaemonClient>;
  private readonly closed = new AbortController();

  constructor(options: ConnectionOptions) {
    this.options = options;
  }

  get closedSignal(): AbortSignal {
    return this.closed.signal;
  }

  assertOpen(path?: RemotePath) {
    if (!this.closed.signal.aborted) return;
    const error = new RpcProtocolError("DISCONNECTED", "Command session is closed");
    throw path ? beforeSendFailure(path, error) : error;
  }

  private async connect(signal?: AbortSignal) {
    this.assertOpen();
    signal?.throwIfAborted();
    this.connection ??= connectOrStartDaemon(this.options, this.closed.signal);
    try {
      const client = signal ? await raceSignal(this.connection, signal) : await this.connection;
      return client.call;
    } finally {
      this.assertOpen();
    }
  }

  private async connectBefore(deadlineMs: number, command: string) {
    const timeout = new RpcProtocolError("TIMEOUT", `${command} timed out before request`);
    function timeLeft() {
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) throw timeout;
      return remaining;
    }
    const expired = Promise.withResolvers<never>();
    using _timer = setTimeout(() => expired.reject(timeout), timeLeft());
    const call = await Promise.race([this.connect(), expired.promise]);
    return { call, remaining: timeLeft() };
  }

  close() {
    this.closed.abort();
  }

  async execute(
    args: CommandArgs<RemotePath>,
    startedAt: number,
    onSent?: (receipt: InputErrorData | EvalErrorData) => void,
    consume?: LogConsumer,
    signal?: AbortSignal,
  ) {
    const { path, timeoutMs } = args;
    const request = async <M extends DaemonMethodName>(
      method: M,
      query: DaemonParams<NoInfer<M>>,
    ) => {
      const call = await this.connect(signal);
      signal?.throwIfAborted();
      try {
        return await call(method, query, { timeoutMs, ...(signal && { signal }) });
      } catch (error) {
        if (error instanceof RpcCancelledError && signal?.aborted) throw signal.reason;
        throw error;
      }
    };
    switch (path) {
      case "logs": {
        if (signal) throw new RpcProtocolError("INTERNAL", "AbortSignal is not supported for logs");
        if (!consume) throw new RpcProtocolError("INTERNAL", "Missing log consumer");
        const params = parseLogs(args, startedAt);
        const { call, remaining } = await this.connectBefore(params.deadlineMs, "Logs");
        return {
          path,
          data: await call(DaemonMethod.LOGS, params, {
            timeoutMs: remaining,
            logs: { consume, deadlineMs: params.deadlineMs },
          }),
        };
      }
      case "devices":
        return { path, data: await request(DaemonMethod.DEVICES_LIST, {}) };
      case "locks":
        return { path, data: await request(DaemonMethod.LOCK_LIST, {}) };
      case "apps":
        return { path, data: await request(DaemonMethod.APPS_LIST, args.values) };
      case "lock":
        return {
          path,
          data: await request(DaemonMethod.LOCK_ACQUIRE, args.values),
        };
      case "unlock":
        return {
          path,
          data: await request(DaemonMethod.LOCK_RELEASE, args.values),
        };
      case "tree": {
        const [rootId] = args.operands;
        const query = { ...args.values, ...(rootId !== undefined && { rootId }) };
        return { path, data: await request(DaemonMethod.TREE_GET, query) };
      }
      case "locate": {
        const query = { ...args.values, ref: args.operands[0] };
        return { path, data: await request(DaemonMethod.LOCATE, query) };
      }
      case "find":
        return { path, data: await request(DaemonMethod.FIND, parseFind(args)) };
    }

    if (signal) throw new RpcProtocolError("INTERNAL", `AbortSignal is not supported for ${path}`);

    let input: InputParams | undefined;
    let sent: InputErrorData | EvalErrorData | undefined;
    const submitted = () => {
      if (!input) sent = { execution: "unknown" };
      else if (isEditorInput(input)) sent = { delivery: "unknown" };
      else sent = { delivery: "unknown", release: "unknown" };
      onSent?.(sent);
    };
    try {
      if (path === "eval") {
        const query = await parseEval(args, startedAt);
        const call = await this.connect();
        const data = await call(DaemonMethod.EVAL, query, {
          timeoutMs: receiptTimeout(query.deadlineMs, "Eval"),
          onSent: submitted,
        });
        return { path, data };
      }
      input = await parseInput(args, startedAt);
      const { call } = await this.connectBefore(input.deadlineMs, "Input");
      const data = await call(DaemonMethod.INPUT, input, {
        timeoutMs: receiptTimeout(input.deadlineMs, "Input"),
        onSent: submitted,
      });
      return { path, params: input, data };
    } catch (cause) {
      if (!sent) throw beforeSendFailure(path, cause);
      const error = toProtocolError(cause);
      if (!(error instanceof RpcRemoteError))
        throw new RpcProtocolError(error.code, error.message, sent);
      if (input ? matchesInputError(input, error.data) : matchesEvalError(error.code, error.data))
        throw error;
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Invalid mobileuse-daemon ${path === "eval" ? "eval" : "input"} error receipt`,
        sent,
      );
    }
  }
}

export type CommandResult = Awaited<ReturnType<CommandSession["execute"]>>;
