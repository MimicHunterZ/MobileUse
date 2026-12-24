import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { loadScript, scriptLocation } from "./load.ts";
import type { Script, ScriptResult } from "./runner.ts";

function flush(stream: NodeJS.WriteStream) {
  if (!stream.writableLength) return;
  return new Promise<void>((resolve) => stream.write("", () => resolve()));
}

process.once("disconnect", () => process.exit(1));
process.once("message", async ({ source, code }: Script) => {
  const url = pathToFileURL(source).href;
  let sent = false;
  function finish(result: ScriptResult) {
    if (sent) return;
    process.send?.(result, async () => {
      await Promise.all([flush(process.stdout), flush(process.stderr)]);
      process.exit();
    });
    sent = true;
  }
  function fail(reason: unknown) {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    finish({
      ok: false,
      code: error instanceof SyntaxError ? "COMPILE_ERROR" : "INTERNAL",
      message: error.message,
      data: scriptLocation(url, source, code, error),
    });
  }
  process.on("uncaughtException", fail);
  process.on("unhandledRejection", fail);
  try {
    const main = await loadScript(url, code);
    const data = await main();
    // Node reports unhandled rejections after draining this turn's microtasks.
    await setImmediate();
    finish({ ok: true, data: data ?? null });
  } catch (error) {
    fail(error);
  }
});
