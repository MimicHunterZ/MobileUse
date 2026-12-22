import { constants, openSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Socket } from "node:net";
import { buffer } from "node:stream/consumers";
import {
  checkSchema,
  DaemonMethod,
  type EvalParams,
  type EvalRuntime,
  type EvalThread,
  matchesEvalError,
  ObjectHandleSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, getStringFlag, parseNodeRef, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export const evalUsage =
  "eval [@ref|obj_…] <code|--file path> [--runtime native|flutter] [--library <uri-or-suffix>] [--thread main|worker]";

const EVAL_RUNTIMES = ["native", "flutter"] as const satisfies readonly EvalRuntime[];
const EVAL_THREADS = ["main", "worker"] as const satisfies readonly EvalThread[];

function parseEnumFlag<T extends string>(
  flags: CommandArgs["flags"],
  key: string,
  allowed: readonly T[],
): T | undefined {
  const raw = getStringFlag(flags, key);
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
  if (repeated) throw new RpcProtocolError("INVALID_ARGS", `Repeated option: ${repeated}`);
  for (const [key, value] of flags) {
    if (
      ![
        "device",
        "app",
        "lock",
        "timeout",
        "pretty",
        "file",
        "thread",
        "runtime",
        "library",
      ].includes(key) ||
      value === ""
    )
      throw new RpcProtocolError("INVALID_ARGS", `Invalid eval option --${key}`);
  }
  const file = getStringFlag(flags, "file");
  const operands = positionals.slice(1);
  let code = file ? undefined : operands.pop();
  let target = operands[0];
  if (
    operands.length > 1 ||
    target === "" ||
    (!file && (!code || /^@\d+$/.test(code) || checkSchema(ObjectHandleSchema, code)))
  ) {
    throw new RpcProtocolError("INVALID_ARGS", `Expected ${evalUsage}`);
  }
  if (target?.startsWith("@")) target = `@${parseNodeRef(target)}`;
  else if (target && !checkSchema(ObjectHandleSchema, target))
    throw new RpcProtocolError("INVALID_ARGS", "Expected @ref or object handle");
  const runtime = parseEnumFlag(flags, "runtime", EVAL_RUNTIMES);
  const rawLibrary = getStringFlag(flags, "library");
  if (rawLibrary !== undefined && !rawLibrary.trim()) {
    throw new RpcProtocolError("INVALID_ARGS", "Invalid eval option --library");
  }
  const library = rawLibrary?.trim();
  const thread = parseEnumFlag(flags, "thread", EVAL_THREADS);
  const deadlineMs = startedAt + args.timeoutMs;
  if (file) {
    const signal = AbortSignal.timeout(remainingTime(deadlineMs));
    try {
      code = new TextDecoder("utf-8", { fatal: true }).decode(await readSource(file, signal));
    } catch (error) {
      if (signal.aborted) throw new RpcProtocolError("TIMEOUT", "Eval deadline exceeded");
      throw new RpcProtocolError("INVALID_ARGS", `Cannot read source file ${file}: ${error}`);
    }
  }
  remainingTime(deadlineMs);
  if (!code?.trim()) throw new RpcProtocolError("INVALID_ARGS", "Empty code snippet");
  return {
    ...snapshotTarget(args),
    ...(target && { target }),
    ...(runtime && { runtime }),
    ...(library && { library }),
    ...(thread && { thread }),
    ...(file && { file }),
    code,
    deadlineMs,
  };
}

export class EvalRequest {
  private written = false;

  send(call: CallDaemon, params: EvalParams) {
    const remaining = remainingTime(params.deadlineMs);
    return call(DaemonMethod.EVAL, params, remaining + 200, () => {
      this.written = true;
    });
  }

  failure(error: RpcProtocolError) {
    if (this.written && error instanceof RpcRemoteError) {
      if (matchesEvalError(error.code, error.data)) return error;
      return new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid mused eval error receipt", {
        execution: "unknown",
      });
    }
    return new RpcProtocolError(error.code, error.message, {
      execution: this.written ? "unknown" : "not_started",
    });
  }
}
