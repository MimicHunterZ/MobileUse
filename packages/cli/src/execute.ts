import {
  DaemonMethod,
  type EvalErrorData,
  type InputErrorData,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "./argv.ts";
import { listApps, listDevices, parseApps } from "./commands/devices.ts";
import { EvalRequest, evalNotStartedFailure, parseEval } from "./commands/eval.ts";
import { find, parseFind } from "./commands/find.ts";
import { InputRequest, inputNotSentFailure, isInputAction, parseInput } from "./commands/input.ts";
import { locate, parseLocate } from "./commands/locate.ts";
import {
  acquireLock,
  listLocks,
  parseAcquireLock,
  parseReleaseLock,
  releaseLock,
} from "./commands/locks.ts";
import { type LogConsumer, parseLogs } from "./commands/logs.ts";
import { parseTree, tree } from "./commands/tree.ts";
import { connectOrStartDaemon, type DaemonClient } from "./daemon-client.ts";

export type RemotePath = Exclude<
  CommandArgs["path"],
  "daemon status" | "daemon stop" | "skill install" | "run"
>;
export type ConnectionOptions = NonNullable<Parameters<typeof connectOrStartDaemon>[0]>;

export function toProtocolError(err: unknown): RpcProtocolError {
  return err instanceof RpcProtocolError
    ? err
    : new RpcProtocolError("INTERNAL", err instanceof Error ? err.message : String(err));
}

export function beforeSendFailure(path: string, err: unknown) {
  const error = toProtocolError(err);
  if (path === "eval") return evalNotStartedFailure(error);
  return isInputAction(path) ? inputNotSentFailure(error) : error;
}

export class CommandSession {
  private readonly options: ConnectionOptions;
  private connection?: Promise<DaemonClient>;
  private client?: DaemonClient;
  private closed = false;

  constructor(options: ConnectionOptions) {
    this.options = options;
  }

  assertOpen(path?: RemotePath) {
    if (!this.closed) return;
    const error = new RpcProtocolError("DISCONNECTED", "Command session is closed");
    throw path ? beforeSendFailure(path, error) : error;
  }

  private async connect() {
    this.assertOpen();
    this.connection ??= connectOrStartDaemon(this.options, () => this.assertOpen());
    const client = await this.connection;
    if (this.closed) {
      client.close();
      throw new RpcProtocolError("DISCONNECTED", "Command session closed during connection");
    }
    this.client = client;
    return client.call;
  }

  private async connectBefore(deadlineMs: number) {
    const remaining = deadlineMs - Date.now();
    const timeout = new RpcProtocolError("TIMEOUT", "Logs timed out before request");
    if (remaining <= 0) throw timeout;
    const expired = Promise.withResolvers<never>();
    using _timer = setTimeout(() => expired.reject(timeout), remaining);
    return await Promise.race([this.connect(), expired.promise]);
  }

  close() {
    this.closed = true;
    this.client?.close();
  }

  async execute(
    args: CommandArgs<RemotePath>,
    startedAt: number,
    onSent?: (receipt: InputErrorData | EvalErrorData) => void,
    consume?: LogConsumer,
  ) {
    const { path, timeoutMs } = args;
    switch (path) {
      case "logs": {
        if (!consume) throw new RpcProtocolError("INTERNAL", "Missing log consumer");
        const params = parseLogs(args, startedAt);
        const call = await this.connectBefore(params.deadlineMs);
        const remaining = params.deadlineMs - Date.now();
        if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", "Logs timed out before request");
        return {
          path,
          data: await call(DaemonMethod.LOGS, params, remaining, undefined, {
            consume,
            deadlineMs: params.deadlineMs,
          }),
        };
      }
      case "devices":
        return { path, data: await listDevices(await this.connect(), timeoutMs) };
      case "locks":
        return { path, data: await listLocks(await this.connect(), timeoutMs) };
      case "apps":
        return { path, data: await listApps(await this.connect(), parseApps(args), timeoutMs) };
      case "lock":
        return {
          path,
          data: await acquireLock(await this.connect(), parseAcquireLock(args), timeoutMs),
        };
      case "unlock":
        return {
          path,
          data: await releaseLock(await this.connect(), parseReleaseLock(args), timeoutMs),
        };
      case "tree":
        return { path, data: await tree(await this.connect(), parseTree(args), timeoutMs) };
      case "locate":
        return { path, data: await locate(await this.connect(), parseLocate(args), timeoutMs) };
      case "find": {
        const params = parseFind(args);
        return { path, data: await find(await this.connect(), params, timeoutMs) };
      }
      case "eval": {
        const request = new EvalRequest();
        try {
          const params = await parseEval(args, startedAt);
          return { path, data: await request.send(await this.connect(), params, onSent) };
        } catch (err) {
          throw request.failure(toProtocolError(err));
        }
      }
      default: {
        const request = new InputRequest();
        try {
          const params = parseInput(args, startedAt);
          return { path, params, data: await request.send(await this.connect(), params, onSent) };
        } catch (err) {
          throw request.failure(toProtocolError(err), path);
        }
      }
    }
  }
}

export type CommandResult = Awaited<ReturnType<CommandSession["execute"]>>;
