import { text } from "node:stream/consumers";
import type { CommandArgs } from "../argv.ts";
import type { Script } from "../code-mode/runner.ts";

export async function parseRun({ operands: [inline] }: CommandArgs<"run">): Promise<Script> {
  if (inline !== undefined) return { source: "<inline>", code: inline };
  return { source: "<stdin>", code: await text(process.stdin) };
}
