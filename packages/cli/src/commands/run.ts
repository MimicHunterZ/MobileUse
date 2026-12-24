import { readFile } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { CommandArgs } from "../argv.ts";
import type { Script } from "../code-mode/runner.ts";

export async function parseRun({
  operands: [inline],
  values: { file },
}: CommandArgs<"run">): Promise<Script> {
  if (file !== undefined) {
    if (inline !== undefined)
      throw new RpcProtocolError("INVALID_ARGS", "Cannot combine inline code and --file");
    try {
      const code = new TextDecoder("utf-8", { fatal: true }).decode(await readFile(file));
      return { source: file, code };
    } catch (error) {
      throw new RpcProtocolError("INVALID_ARGS", `Cannot read source file ${file}: ${error}`, {
        source: file,
      });
    }
  }
  if (inline !== undefined) return { source: "<inline>", code: inline };
  return { source: "<stdin>", code: await text(process.stdin) };
}
