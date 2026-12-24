import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

export interface AdbFileOutput {
  path: string;
  bytes: number;
}

// The caller owns its private extraction directory and removes partial files on failure.
export async function streamAdbFile(
  executable: string,
  args: string[],
  timeoutMs: number,
  signal: AbortSignal | undefined,
  output: AdbFileOutput,
) {
  signal?.throwIfAborted();
  const timeout = AbortSignal.timeout(timeoutMs);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const child = spawn(executable, args, { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    if (stderr.length < 4096) stderr += chunk.slice(0, 4096 - stderr.length);
  });
  let failure: Error | undefined;
  const closed = new Promise<number | null>((resolve) => {
    child.on("error", (error) => {
      failure = error;
    });
    child.once("close", resolve);
  });
  const abort = () => {
    if (child.exitCode === null && child.signalCode === null && !child.killed)
      child.kill("SIGKILL");
  };
  stop.addEventListener("abort", abort, { once: true });
  let bytes = 0;
  try {
    await pipeline(
      child.stdout,
      async function* (chunks) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > output.bytes)
            throw new RpcProtocolError("INTERNAL", "ADB file exceeds advertised size");
          yield chunk;
        }
      },
      createWriteStream(output.path, { flags: "wx", mode: 0o600 }),
      { signal: stop },
    );
    const code = await closed;
    stop.throwIfAborted();
    if (failure) throw failure;
    if (code !== 0)
      throw new RpcProtocolError("INTERNAL", stderr.trim() || `ADB file transfer exited ${code}`);
    if (bytes !== output.bytes)
      throw new RpcProtocolError("INTERNAL", "Incomplete ADB file transfer");
    return { stdout: "", stderr };
  } catch (error) {
    abort();
    await closed;
    signal?.throwIfAborted();
    if (timeout.aborted) throw new RpcProtocolError("TIMEOUT", "ADB file transfer timed out");
    throw error;
  } finally {
    stop.removeEventListener("abort", abort);
  }
}
