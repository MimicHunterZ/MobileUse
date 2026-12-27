import { fstatSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { LogConsumer } from "./commands/logs.ts";

function pipeCheck(): (() => void) | undefined {
  const { fd } = process.stdout;
  const stat = fstatSync(fd);
  if (!stat.isFIFO() && !stat.isSocket()) return;
  if (process.platform !== "linux" || !stat.isFIFO()) {
    const empty = Buffer.alloc(0);
    return () => writeSync(fd, empty);
  }
  // Linux accepts zero-byte pipe writes before checking for readers.
  try {
    return createRequire(import.meta.url)(`../dist/mobileuse-log-pipe-${process.arch}.node`);
  } catch (cause) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      `Cannot monitor Linux ${process.arch} log pipes. Build the CLI from source on this host. ${cause}`,
    );
  }
}

export function monitorLogPipe(stop: (error: NodeJS.ErrnoException) => void) {
  const check = pipeCheck();
  function probe(): NodeJS.ErrnoException | undefined {
    try {
      check?.();
      return undefined;
    } catch (error) {
      if (error instanceof Error) return error;
      throw error;
    }
  }

  const consume: LogConsumer = async (payload) => {
    if ("ready" in payload) {
      const error = probe();
      if (error?.code === "EPIPE") return false;
      if (error) throw error;
      process.stderr.write(`${JSON.stringify(payload)}\n`);
      return true;
    }
    const json = payload.records.map((record) => JSON.stringify(record)).join("\n");
    return new Promise<boolean>((resolve, reject) => {
      process.stdout.write(`${json}\n`, (error) => {
        if (error) reject(error);
        else resolve(true);
      });
    });
  };

  // An idle subscription never writes a record that would expose a closed reader.
  const timer =
    check &&
    setInterval(() => {
      const error = probe();
      if (error) stop(error);
    }, 250).unref();
  process.stdout.on("error", stop);
  return {
    consume,
    [Symbol.dispose]() {
      clearInterval(timer);
      process.stdout.off("error", stop);
    },
  };
}
