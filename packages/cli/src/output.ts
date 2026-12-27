import { type JsonValue, stringifyJson } from "@mimichunterz/mobileuse-protocol";
import type { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { failureEnvelope, successEnvelope } from "./definitions/envelope.ts";
import { exitCodeForError, SUCCESS_EXIT_CODE } from "./exit-codes.ts";

export interface CliRunResult {
  exitCode: number;
  stdout: string;
  stderr?: string;
  stderrDeadlineMs?: number;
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

export function scriptSuccess(json: string, startedAt: number, pretty: boolean): CliRunResult {
  // JSON.rawJSON can contain lone surrogates. UTF-8 stdout would replace them with U+FFFD.
  if (!json.isWellFormed()) {
    json = json.replace(/[\uD800-\uDFFF]/gu, (unit) => `\\u${unit.charCodeAt(0).toString(16)}`);
  }
  // Only the CLI controls the envelope. Insert the validated worker JSON verbatim.
  const slot = "__mobileuse_script_result__";
  const result = jsonSuccess("run", slot, startedAt, pretty);
  return { ...result, stdout: result.stdout.replace(JSON.stringify(slot), () => json) };
}

export function jsonFailure(
  command: string,
  error: RpcProtocolError,
  startedAt: number,
  pretty: boolean,
  timeoutMs: number,
): CliRunResult {
  const json = formatJson(failureEnvelope(command, error, Date.now() - startedAt), pretty);
  const exitCode = exitCodeForError(error.code);
  return command === "logs"
    ? { exitCode, stdout: "", stderr: json, stderrDeadlineMs: startedAt + timeoutMs }
    : { exitCode, stdout: json };
}
