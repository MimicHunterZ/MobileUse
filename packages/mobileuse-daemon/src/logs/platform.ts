import { execFile, spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

const run = promisify(execFile);

export function addOwner<K>(owners: Map<K, string | null>, key: K, app: string): void {
  const previous = owners.get(key);
  owners.set(key, previous === undefined || previous === app ? app : null);
}

export async function output(file: string, args: string[], signal: AbortSignal, input?: string) {
  signal.throwIfAborted();
  const task = run(file, args, { maxBuffer: Infinity });
  using _abort = addAbortListener(signal, () => task.child.kill("SIGKILL"));
  let inputError: Error | undefined;
  if (input !== undefined && task.child.stdin) {
    task.child.stdin.once("error", (error) => {
      inputError = error;
    });
    task.child.stdin.end(input);
  }
  const { stdout } = await task.finally(() => signal.throwIfAborted());
  if (inputError) throw inputError;
  return stdout;
}

export async function* readChunks(
  file: string,
  args: string[],
  signal: AbortSignal,
  onUnexpectedExit?: (error: Error) => void,
): AsyncGenerator<Buffer> {
  signal.throwIfAborted();
  const child = spawn(file, args, { stdio: ["ignore", "pipe", "pipe"] });
  let detail = "";
  let started = false;
  let stopping = false;
  if (onUnexpectedExit)
    child.once("exit", () => {
      if (!stopping && !signal.aborted)
        onUnexpectedExit(
          new RpcProtocolError("DISCONNECTED", detail || `${file} log stream ended`),
        );
    });
  let timer: NodeJS.Timeout | undefined;
  child.once("error", (error) => {
    detail = error.message;
  });
  child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
    detail = chunk.trim();
  });
  const closed = new Promise<number | null>((resolve) => child.once("close", resolve));
  function interrupt() {
    clearTimeout(timer);
    child.kill(file === "xcrun" ? "SIGINT" : "SIGTERM");
    timer = setTimeout(() => child.kill("SIGKILL"), 2000).unref();
  }
  function stop() {
    stopping = true;
    if (child.exitCode !== null || child.signalCode !== null) return;
    // simctl installs signal forwarding after spawn. An early interrupt orphans the simulator process.
    if (file === "xcrun" && !started) {
      child.stdout.once("data", interrupt);
      timer = setTimeout(interrupt, 5000).unref();
      child.stdout.resume();
    } else interrupt();
  }
  using _abort = addAbortListener(signal, stop);
  try {
    for await (const chunk of child.stdout) {
      started = true;
      signal.throwIfAborted();
      yield chunk;
    }
    const code = await closed;
    signal.throwIfAborted();
    if (code !== 0)
      throw new RpcProtocolError("DISCONNECTED", `${file} logs failed: ${detail || code}`);
  } finally {
    if (!signal.aborted) stop();
    await closed;
    clearTimeout(timer);
  }
}

export async function* lineBatches(chunks: AsyncIterable<Buffer>) {
  const decoder = new TextDecoder();
  const pending: string[] = [];
  for await (const chunk of chunks) {
    const lines = decoder.decode(chunk, { stream: true }).split("\n");
    const tail = lines.pop() ?? "";
    if (lines.length) {
      if (pending.length) {
        lines[0] = pending.join("") + (lines[0] ?? "");
        pending.length = 0;
      }
      yield lines;
    }
    if (tail) pending.push(tail);
  }
  const last = pending.join("") + decoder.decode();
  if (last) yield [last];
}
