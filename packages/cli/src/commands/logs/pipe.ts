import { closeSync, constants, fstatSync, openSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { ReadStream } from "node:tty";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { LogConsumer } from "./client.ts";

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
    const dist = import.meta.filename.endsWith(".ts") ? "../../../dist" : ".";
    return createRequire(import.meta.url)(`${dist}/mobileuse-log-pipe-${process.arch}.node`);
  } catch (cause) {
    throw new RpcProtocolError(
      "UNSUPPORTED",
      `Cannot monitor Linux ${process.arch} log pipes. Build the CLI from source on this host. ${cause}`,
    );
  }
}

function terminalOutput(output: NodeJS.WriteStream & { fd: number }, signal?: AbortSignal) {
  if (!output.isTTY || process.platform === "win32") return;
  // tty.WriteStream forces blocking writes. A write-only tty.ReadStream uses the async socket path.
  const path = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd";
  const fd = openSync(
    `${path}/${output.fd}`,
    constants.O_WRONLY | constants.O_NOCTTY | constants.O_NONBLOCK,
  );
  try {
    return new ReadStream(fd, { readable: false, writable: true, signal });
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function brokenPipe(error: unknown) {
  return error instanceof Error && "code" in error && error.code === "EPIPE";
}

export async function writeLogStatus(
  text: string,
  deadlineMs: number | undefined,
  signal?: AbortSignal,
) {
  const terminal = terminalOutput(process.stderr, signal);
  const output = terminal ?? process.stderr;
  const sent = Promise.withResolvers<void>();
  output.once("error", sent.reject);
  try {
    output.write(text, (error) => {
      if (!error) sent.resolve();
    });
    const remaining =
      deadlineMs !== undefined && output.writableLength ? deadlineMs - Date.now() : undefined;
    if (remaining !== undefined && remaining <= 0) return;
    using _timer = remaining === undefined ? undefined : setTimeout(sent.resolve, remaining);
    await sent.promise;
  } catch (error) {
    if (!brokenPipe(error)) throw error;
  } finally {
    output.off("error", sent.reject);
    terminal?.destroy();
  }
}

function monitorLogPipe(stop: (error: NodeJS.ErrnoException) => void) {
  const check = pipeCheck();
  const terminal = terminalOutput(process.stdout);
  const output = terminal ?? process.stdout;
  const end = new AbortController();

  const consume: LogConsumer = async (payload, checkActive) => {
    if ("ready" in payload) {
      try {
        check?.();
        await writeLogStatus(`${JSON.stringify(payload)}\n`, undefined, end.signal);
        checkActive();
        check?.();
        return true;
      } catch (error) {
        if (brokenPipe(error)) return false;
        throw error;
      }
    }
    const json = payload.records.map((record) => JSON.stringify(record)).join("\n");
    return new Promise<boolean>((resolve, reject) => {
      output.write(`${json}\n`, (error) => {
        if (error) reject(error);
        else resolve(true);
      });
    });
  };

  // An idle subscription never writes a record that would expose a closed reader.
  const timer =
    check &&
    setInterval(() => {
      try {
        check();
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        stop(error);
      }
    }, 250).unref();
  output.on("error", stop);
  return {
    consume,
    [Symbol.dispose]() {
      clearInterval(timer);
      end.abort();
      output.off("error", stop);
      terminal?.destroy();
    },
  };
}

export async function pipeLogs(
  execute: (consume: LogConsumer) => Promise<unknown>,
  close: () => void,
) {
  let pipeError: NodeJS.ErrnoException | undefined;
  using pipe = monitorLogPipe((error) => {
    pipeError ??= error;
    close();
  });
  try {
    await execute(pipe.consume);
  } catch (error) {
    if (pipeError?.code !== "EPIPE") throw pipeError ?? error;
  }
}
