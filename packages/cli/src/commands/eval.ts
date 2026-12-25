import { constants, openSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Socket } from "node:net";
import { buffer } from "node:stream/consumers";
import {
  checkSchema,
  DaemonMethod,
  type EvalErrorData,
  type EvalParams,
  matchesEvalError,
  ObjectHandleSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, scriptArgs, snapshotTarget } from "../argv.ts";
import { type CallDaemon, RequestWrite, receiptTimeoutMs } from "../call-daemon.ts";

import { commands } from "../definitions/runtime.ts";
import { nodeRef } from "../definitions/targets.ts";
import { renderUsages } from "../help.ts";

function remainingTime(deadlineMs: number) {
  const remaining = deadlineMs - Date.now();
  if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", "Eval deadline exceeded");
  return remaining;
}

async function readSource(file: string, signal: AbortSignal) {
  const stats = await stat(file);
  signal.throwIfAborted();
  if (!stats.isFIFO() && !stats.isSocket()) return readFile(file, { signal });
  // A blocking filesystem read on a pipe can outlive cancellation and keep the CLI alive.
  const fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  const pipe = new Socket({ fd, readable: true, writable: false, signal });
  try {
    return await buffer(pipe);
  } finally {
    pipe.destroy();
  }
}

function checkSource(code: unknown, file: unknown) {
  if ((code === undefined) === (file === undefined))
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Expected ${renderUsages("eval", commands.eval)[0]}`,
    );
}

export function scriptEvalArgs(
  options: Record<string, unknown>,
  defaults: CommandArgs<"run">["values"],
) {
  const { target, code, ...flags } = options;
  const { file } = flags;
  checkSource(code, file);
  const operands: string[] = [];
  if ("target" in options) {
    if (typeof target !== "string")
      throw new RpcProtocolError("INVALID_ARGS", "Expected @ref or object handle");
    operands.push(target);
  }
  if (code !== undefined) {
    if (typeof code !== "string")
      throw new RpcProtocolError("INVALID_ARGS", "Expected eval code as a string");
    operands.push(code);
  }
  return scriptArgs("eval", operands, flags, defaults);
}

export async function parseEval(args: CommandArgs<"eval">, startedAt: number): Promise<EvalParams> {
  const { file, runtime, library: rawLibrary, thread } = args.values;
  const [first, second] = args.operands;
  let code = second ?? (file === undefined ? first : undefined);
  let target = file !== undefined || second !== undefined ? first : undefined;
  checkSource(code, file);
  if (code !== undefined && (/^@\d+$/.test(code) || checkSchema(ObjectHandleSchema, code))) {
    throw new RpcProtocolError(
      "INVALID_ARGS",
      `Expected ${renderUsages("eval", commands.eval)[0]}`,
    );
  }
  if (target !== undefined && !checkSchema(ObjectHandleSchema, target)) {
    const ref = nodeRef.parse(target);
    if (ref === undefined)
      throw new RpcProtocolError("INVALID_ARGS", "Expected @ref or object handle");
    target = `@${ref}`;
  }
  if (rawLibrary !== undefined && !rawLibrary.trim()) {
    throw new RpcProtocolError("INVALID_ARGS", "Invalid eval option --library");
  }
  const library = rawLibrary?.trim();
  const deadlineMs = startedAt + args.timeoutMs;
  if (file !== undefined) {
    const signal = AbortSignal.timeout(remainingTime(deadlineMs));
    try {
      code = new TextDecoder("utf-8", { fatal: true }).decode(await readSource(file, signal));
    } catch (error) {
      if (signal.aborted) throw new RpcProtocolError("TIMEOUT", "Eval deadline exceeded");
      throw new RpcProtocolError("INVALID_ARGS", `Cannot read source file ${file}: ${error}`);
    }
  }
  remainingTime(deadlineMs);
  if (code === undefined || !code.trim())
    throw new RpcProtocolError("INVALID_ARGS", "Empty code snippet");
  return {
    ...snapshotTarget(args),
    ...(target !== undefined && { target }),
    ...(runtime !== undefined && { runtime }),
    ...(library !== undefined && { library }),
    ...(thread !== undefined && { thread }),
    ...(file !== undefined && { file }),
    code,
    deadlineMs,
  };
}

export function evalNotStartedFailure(error: RpcProtocolError): RpcProtocolError {
  return new RpcProtocolError(error.code, error.message, { execution: "not_started" });
}

export class EvalRequest {
  private readonly write = new RequestWrite();
  private readonly unknown = { execution: "unknown" } satisfies EvalErrorData;

  send(call: CallDaemon, params: EvalParams, onSent?: (receipt: EvalErrorData) => void) {
    const remaining = remainingTime(params.deadlineMs);
    return call(
      DaemonMethod.EVAL,
      params,
      receiptTimeoutMs(remaining),
      this.write.track(this.unknown, onSent),
    );
  }

  failure(error: RpcProtocolError) {
    if (!this.write.written) return evalNotStartedFailure(error);
    if (!(error instanceof RpcRemoteError)) {
      return new RpcProtocolError(error.code, error.message, this.unknown);
    }
    if (matchesEvalError(error.code, error.data)) return error;
    return new RpcProtocolError(
      "PROTOCOL_MISMATCH",
      "Invalid mobileuse-daemon eval error receipt",
      this.unknown,
    );
  }
}
