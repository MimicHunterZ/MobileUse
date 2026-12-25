import { fork } from "node:child_process";
import { once } from "node:events";
import { extname } from "node:path";
import {
  checkSchema,
  type ErrorCode,
  ErrorCodeSchema,
  type JsonValue,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

import type { CommandArgs } from "../argv.ts";
import { commands as definitions } from "../definitions/runtime.ts";
import type { ConnectionOptions, RemotePath } from "../execute.ts";

export interface ScriptRequest extends Script {
  pretty: boolean;
  defaults: CommandArgs<"run">["values"];
  connection: ConnectionOptions;
}

export interface Script {
  source: string;
  code: string;
}

type CommandRecord = {
  command: RemotePath;
  status: "pending" | "succeeded" | "failed";
  code?: ErrorCode;
  data?: JsonValue;
};

export type Progress = { index: number; record: CommandRecord };

export type ScriptResult =
  | { ok: true; json: string }
  | { ok: false; code: ErrorCode; message: string; data: Record<string, JsonValue> };

export function sendToRunner(payload: Progress | ScriptResult, callback?: () => void) {
  process.send?.({ type: "mobileuse.run", payload }, undefined, undefined, callback);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPayload(value: unknown): value is Progress | ScriptResult {
  if (!isObject(value)) return false;
  const { index, record, ok, code, message, data, json } = value;
  if ("record" in value) {
    if (!Number.isSafeInteger(index) || !isObject(record)) return false;
    const { command, status, code } = record;
    return (
      typeof command === "string" &&
      Object.hasOwn(definitions, command) &&
      command !== "run" &&
      !command.startsWith("daemon ") &&
      (status === "pending" ||
        status === "succeeded" ||
        (status === "failed" && checkSchema(ErrorCodeSchema, code)))
    );
  }
  if (ok === true) return typeof json === "string";
  return (
    ok === false &&
    checkSchema(ErrorCodeSchema, code) &&
    typeof message === "string" &&
    isObject(data)
  );
}

export async function runScript(script: ScriptRequest): Promise<string> {
  const url = new URL(`./worker${extname(import.meta.filename)}`, import.meta.url);
  const child = fork(url, { stdio: ["ignore", 2, 2, "ipc"] });
  let result: ScriptResult | undefined;
  const commands: CommandRecord[] = [];
  let invalid = false;
  child.on("message", (message: unknown) => {
    if (!isObject(message)) return;
    const { type, payload } = message;
    if (type !== "mobileuse.run") return;
    if (!isPayload(payload)) {
      invalid = true;
      return;
    }
    if ("record" in payload) {
      const { index, record } = payload;
      const prior = commands[index];
      if (
        index === commands.length
          ? record.status !== "pending"
          : prior?.status !== "pending" || prior.command !== record.command
      ) {
        invalid = true;
        return;
      }
      commands[index] = record;
      return;
    }
    result = payload;
  });
  const signals = ["SIGHUP", "SIGINT", "SIGTERM"] as const;
  const cancel = () => child.kill("SIGKILL");
  for (const signal of signals) process.on(signal, cancel);
  try {
    child.send(script);
    await once(child, "close");
  } finally {
    for (const signal of signals) process.off(signal, cancel);
    if (child.exitCode === null && child.signalCode === null) cancel();
  }
  const { exitCode: code, signalCode: signal } = child;
  if (invalid || code !== 0 || result === undefined) {
    throw new RpcProtocolError(
      "INTERNAL",
      invalid ? "Invalid script IPC message" : `Script exited without a result (${signal ?? code})`,
      {
        source: script.source,
        exitCode: code,
        signal,
        commands,
      },
    );
  }
  if (!result.ok)
    throw new RpcProtocolError(result.code, result.message, { ...result.data, commands });
  try {
    // Validate exactly one JSON value. Re-encoding the parsed value would round raw numbers.
    JSON.parse(result.json);
    return result.json;
  } catch {
    throw new RpcProtocolError("INTERNAL", "Invalid script JSON result", {
      source: script.source,
      commands,
    });
  }
}
