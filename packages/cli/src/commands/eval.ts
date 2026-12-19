import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  checkSchema,
  DaemonMethod,
  type EvalErrorData,
  EvalErrorDataSchema,
  type EvalParams,
  ObjectHandleSchema,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, getStringFlag, parseNodeRef, snapshotTarget } from "../argv.ts";
import type { CallDaemon } from "../call-daemon.ts";

export const evalUsage =
  "eval [@ref|obj_…] <code|--file path> [--thread main|worker] [--build profile.json]";

export async function parseEval(
  args: CommandArgs,
  startedAt: number,
  defaultBuild: string | undefined,
): Promise<EvalParams> {
  const { flags, positionals, repeated } = args;
  if (repeated) throw new RpcProtocolError("INVALID_ARGS", `Repeated option: ${repeated}`);
  for (const [key, value] of flags) {
    if (
      !["device", "app", "lock", "timeout", "pretty", "file", "thread", "build"].includes(key) ||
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
  const thread = getStringFlag(flags, "thread") ?? (target ? "main" : "worker");
  if (thread !== "main" && thread !== "worker")
    throw new RpcProtocolError("INVALID_ARGS", "Expected --thread main|worker");
  if (file) {
    try {
      code = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file));
    } catch (error) {
      throw new RpcProtocolError("INVALID_ARGS", `Cannot read Kotlin file ${file}: ${error}`);
    }
  }
  if (!code?.trim()) throw new RpcProtocolError("INVALID_ARGS", "Empty Kotlin snippet");
  const build = getStringFlag(flags, "build") ?? defaultBuild;
  return {
    ...snapshotTarget(args),
    ...(target && { target }),
    code,
    thread,
    ...(build && { build: resolve(build) }),
    deadlineMs: startedAt + args.timeoutMs,
  };
}

export class EvalRequest {
  private written = false;

  send(call: CallDaemon, params: EvalParams) {
    const remaining = params.deadlineMs - Date.now();
    if (remaining <= 0) throw new RpcProtocolError("TIMEOUT", "Eval deadline exceeded");
    return call(DaemonMethod.EVAL, params, remaining + 200, () => {
      this.written = true;
    });
  }

  failure(error: RpcProtocolError) {
    if (
      this.written &&
      error instanceof RpcRemoteError &&
      checkSchema<EvalErrorData>(EvalErrorDataSchema, error.data)
    )
      return error;
    return new RpcProtocolError(error.code, error.message, {
      execution: this.written ? "unknown" : "not_started",
    });
  }
}
