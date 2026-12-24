import { fork } from "node:child_process";
import { once } from "node:events";
import { extname } from "node:path";
import type { ErrorCode, JsonValue } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

import type { CommandArgs } from "../argv.ts";
import type { ConnectionOptions, RemotePath } from "../execute.ts";

export interface ScriptRequest extends Script {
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
  | { ok: true; data: JsonValue }
  | { ok: false; code: ErrorCode; message: string; data: Record<string, JsonValue> };

export async function runScript(script: ScriptRequest): Promise<JsonValue> {
  const url = new URL(`./worker${extname(import.meta.filename)}`, import.meta.url);
  const child = fork(url, { stdio: ["ignore", 2, 2, "ipc"] });
  let result: ScriptResult | undefined;
  const commands: CommandRecord[] = [];
  child.on("message", (message: ScriptResult | Progress) => {
    if ("record" in message) {
      commands[message.index] = message.record;
      return;
    }
    result = message;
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
  if (code !== 0 || result === undefined) {
    throw new RpcProtocolError("INTERNAL", `Script exited without a result (${signal ?? code})`, {
      source: script.source,
      exitCode: code,
      signal,
      commands,
    });
  }
  if (!result.ok)
    throw new RpcProtocolError(result.code, result.message, { ...result.data, commands });
  return result.data;
}
