import { constants, openSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Socket } from "node:net";
import { buffer } from "node:stream/consumers";
import {
  checkSchema,
  DaemonMethod,
  type EvalParams,
  EvalRuntimes,
  EvalThreads,
  matchesEvalError,
  ObjectHandleSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import {
  assertAllowedFlags,
  type CommandArgs,
  EVAL_VALUE_FLAGS,
  type FlagName,
  type ParsedFlags,
  parseNodeRef,
  snapshotTarget,
  type ValueFlagName,
} from "../argv.ts";
import { type CallDaemon, receiptTimeoutMs } from "../call-daemon.ts";

const EVAL_FLAGS: ReadonlySet<FlagName> = new Set<FlagName>([
  "device",
  "app",
  "lock",
  "timeout",
  "pretty",
  ...EVAL_VALUE_FLAGS,
]);

export const evalUsage = `eval [@ref|obj_…] <code|--file path> [--runtime ${EvalRuntimes.join("|")}] [--library <uri-or-suffix>] [--thread ${EvalThreads.join("|")}]`;

function parseEnumFlag<T extends string>(
  flags: ParsedFlags,
  key: ValueFlagName,
  allowed: readonly T[],
): T | undefined {
  const raw = flags.values[key];
  if (raw === undefined) return undefined;
  const matched = allowed.find((value) => value === raw);
  if (matched === undefined) {
    throw new RpcProtocolError("INVALID_ARGS", `Expected --${key} ${allowed.join("|")}`);
  }
  return matched;
}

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

export async function parseEval(args: CommandArgs, startedAt: number): Promise<EvalParams> {
  const { flags, positionals, repeated } = args;
  if (repeated !== undefined)
    throw new RpcProtocolError("INVALID_ARGS", `Repeated option: ${repeated}`);
  assertAllowedFlags(flags, EVAL_FLAGS, "eval");
  const file = flags.values.file;
  const operands = positionals.slice(1);
  let code = file !== undefined ? undefined : operands.pop();
  let target = operands[0];
  if (
    operands.length > 1 ||
    target === "" ||
    (file === undefined &&
      (code === undefined ||
        code === "" ||
        /^@\d+$/.test(code) ||
        checkSchema(ObjectHandleSchema, code)))
  ) {
    throw new RpcProtocolError("INVALID_ARGS", `Expected ${evalUsage}`);
  }
  if (target?.startsWith("@")) target = `@${parseNodeRef(target)}`;
  else if (target !== undefined && !checkSchema(ObjectHandleSchema, target))
    throw new RpcProtocolError("INVALID_ARGS", "Expected @ref or object handle");
  const runtime = parseEnumFlag(flags, "runtime", EvalRuntimes);
  const rawLibrary = flags.values.library;
  if (rawLibrary !== undefined && !rawLibrary.trim()) {
    throw new RpcProtocolError("INVALID_ARGS", "Invalid eval option --library");
  }
  const library = rawLibrary?.trim();
  const thread = parseEnumFlag(flags, "thread", EvalThreads);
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
  private written = false;

  send(call: CallDaemon, params: EvalParams) {
    const remaining = remainingTime(params.deadlineMs);
    return call(DaemonMethod.EVAL, params, receiptTimeoutMs(remaining), () => {
      this.written = true;
    });
  }

  failure(error: RpcProtocolError) {
    if (!this.written) return evalNotStartedFailure(error);
    if (error instanceof RpcRemoteError) {
      if (matchesEvalError(error.code, error.data)) return error;
      return new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid mused eval error receipt", {
        execution: "unknown",
      });
    }
    return new RpcProtocolError(error.code, error.message, { execution: "unknown" });
  }
}
