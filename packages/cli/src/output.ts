import {
  type JsonValue,
  stringifyJson,
  type TreeGetJsonResult,
} from "@mimichunterz/mobileuse-protocol";
import type { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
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
  error: RpcProtocolError,
  startedAt: number,
  pretty: boolean,
): CliRunResult {
  const { code, message, data } = error;
  return {
    exitCode: exitCodeForError(code),
    stdout: formatJson(
      {
        ok: false,
        command,
        error: { code, message, ...(data && { data }) },
        meta: { schema: "muse.v1", ms: Date.now() - startedAt },
      },
      pretty,
    ),
  };
}
