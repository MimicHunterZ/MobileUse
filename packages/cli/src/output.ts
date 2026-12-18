import {
  checkSchema,
  type InputErrorData,
  InputErrorDataSchema,
  type JsonValue,
  stringifyJson,
  type TreeGetJsonResult,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { exitCodeForError } from "./exit-codes.ts";

export interface CliRunResult {
  exitCode: number;
  stdout: string;
}

function formatJson(value: unknown, pretty: boolean): string {
  return `${stringifyJson(value, pretty)}\n`;
}

export type CliData = JsonValue | TreeGetJsonResult;

export function jsonSuccess(
  command: string,
  data: CliData,
  startedAt: number,
  pretty: boolean,
): CliRunResult {
  return {
    exitCode: 0,
    stdout: formatJson(
      { ok: true, command, data, meta: { schema: "muse.v1", ms: Date.now() - startedAt } },
      pretty,
    ),
  };
}

export function jsonFailure(
  command: string,
  err: unknown,
  startedAt: number,
  pretty: boolean,
  inputFailure?: InputErrorData,
): CliRunResult {
  const error =
    err instanceof RpcProtocolError
      ? err
      : new RpcProtocolError("INTERNAL", err instanceof Error ? err.message : String(err));
  const data =
    inputFailure && !checkSchema<InputErrorData>(InputErrorDataSchema, error.data)
      ? inputFailure
      : error.data;
  return {
    exitCode: exitCodeForError(error.code),
    stdout: formatJson(
      {
        ok: false,
        command,
        error: { code: error.code, message: error.message, ...(data && { data }) },
        meta: { schema: "muse.v1", ms: Date.now() - startedAt },
      },
      pretty,
    ),
  };
}
