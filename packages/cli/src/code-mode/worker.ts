import { pathToFileURL } from "node:url";
import { stringifyJsonIterative } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { createMobileUse } from "./api.ts";
import { Execution } from "./execution.ts";
import { isCompileError, loadScript, scriptLocation } from "./load.ts";
import { type ScriptRequest, type ScriptResult, sendToRunner } from "./runner.ts";

function flush(stream: NodeJS.WriteStream) {
  if (!stream.writableLength) return;
  return new Promise<void>((resolve) => stream.write("", () => resolve()));
}

process.once("disconnect", () => process.exit(1));
process.once("message", async (script: ScriptRequest) => {
  const { source, code } = script;
  const execution = new Execution(script);
  const url = pathToFileURL(source).href;
  let sent = false;
  function finish(result: ScriptResult) {
    if (sent) return;
    execution.close();
    sendToRunner(result, async () => {
      await Promise.all([flush(process.stdout), flush(process.stderr)]);
      process.exit();
    });
    sent = true;
  }
  function fail(reason: unknown, fallback: "COMPILE_ERROR" | "INTERNAL" = "INTERNAL") {
    const error = reason instanceof Error ? reason : new Error(String(reason));
    const rpc = error instanceof RpcProtocolError ? error : undefined;
    finish({
      ok: false,
      code: rpc?.code ?? fallback,
      message: error.message,
      data: { ...rpc?.data, ...scriptLocation(url, source, code, error) },
    });
  }
  process.on("uncaughtException", (error) => fail(error));
  process.on("unhandledRejection", (error) => fail(error));
  let main: Awaited<ReturnType<typeof loadScript>>;
  try {
    main = await loadScript(url, code);
  } catch (error) {
    return fail(error, isCompileError(error) ? "COMPILE_ERROR" : "INTERNAL");
  }
  try {
    const data = await main(createMobileUse(execution));
    await execution.drain();
    if (sent) return;
    // Reading result properties can start more commands. Never retry user getters.
    // The parent embeds this value one level inside the success envelope.
    const json = stringifyJsonIterative(
      data ?? null,
      script.pretty ? (depth) => `\n${"  ".repeat(depth + 1)}` : undefined,
    );
    await execution.drain();
    finish({ ok: true, json });
  } catch (error) {
    fail(error);
  }
});
