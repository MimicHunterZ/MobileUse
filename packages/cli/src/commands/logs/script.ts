import { setImmediate } from "node:timers/promises";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type CommandArgs, scriptArgs } from "../../argv.ts";
import type { LogConsumer } from "./client.ts";

export function scriptLogs(
  options: Record<string, unknown>,
  defaults: CommandArgs<"run">["values"],
) {
  const { onRecord, onReady, ...filters } = options;
  const { follow } = filters;
  if (onReady !== undefined && (typeof onReady !== "function" || follow !== true))
    throw new RpcProtocolError("INVALID_ARGS", "onReady requires a function and follow=true");
  if (typeof onRecord !== "function")
    throw new RpcProtocolError("INVALID_ARGS", "logs requires an onRecord function");
  let failure: { cause: unknown } | undefined;
  const consume: LogConsumer = async (payload, checkActive) => {
    try {
      if ("ready" in payload) return (await onReady?.()) !== false;
      for (const record of payload.records) {
        // A chain of synchronous callbacks would starve cancellation frames on the RPC socket.
        await setImmediate();
        checkActive();
        if ((await onRecord(record)) === false) return false;
      }
      return true;
    } catch (cause) {
      checkActive();
      failure = { cause };
      return false;
    }
  };
  const args = scriptArgs("logs", [], filters, defaults);
  if (args.path !== "logs") throw new Error("Unexpected command path");
  return {
    args: { ...args, consume },
    get failure() {
      return failure;
    },
  };
}
