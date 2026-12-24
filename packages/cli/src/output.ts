import { type JsonValue, stringifyJson } from "@mimichunterz/mobileuse-protocol";
import type { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { failureEnvelope, successEnvelope } from "./definitions/envelope.ts";
import { exitCodeForError, SUCCESS_EXIT_CODE } from "./exit-codes.ts";

export interface CliRunResult {
  exitCode: number;
  stdout: string;
}

function formatJson(value: unknown, pretty: boolean): string {
  return `${stringifyJson(value, pretty)}\n`;
}

export function jsonSuccess(
  command: string,
  data: JsonValue,
  startedAt: number,
  pretty: boolean,
): CliRunResult {
  return {
    exitCode: SUCCESS_EXIT_CODE,
    stdout: formatJson(successEnvelope(command, data, Date.now() - startedAt), pretty),
  };
}

export function jsonFailure(
  command: string,
  error: RpcProtocolError,
  startedAt: number,
  pretty: boolean,
): CliRunResult {
  return {
    exitCode: exitCodeForError(error.code),
    stdout: formatJson(failureEnvelope(command, error, Date.now() - startedAt), pretty),
  };
}
