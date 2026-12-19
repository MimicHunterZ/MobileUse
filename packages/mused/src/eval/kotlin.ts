import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { androidToolchain } from "./toolchain.ts";

function wrapSnippet(code: string): string {
  const lines = code.split(/\r?\n/);
  const first = lines.findIndex((line) => !/^\s*(?:$|\/\/|import\s)/.test(line));
  if (first < 0) throw new RpcProtocolError("INVALID_ARGS", "Expected a Kotlin snippet");
  return [
    "package io.github.mimichunterz.mobileuse.eval",
    ...lines.slice(0, first),
    "fun execute(app: android.app.Application, self: Any?): Any? {",
    "val result = kotlin.run {",
    ...lines.slice(first),
    "}",
    "return result",
    "}",
  ].join("\n");
}

async function java(args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const output: Buffer[] = [];
  let failure: Error | undefined;
  const status = await new Promise<number | null>((resolve) => {
    const child = spawn("java", args, { signal, stdio: ["ignore", "pipe", "pipe"] });
    child.stdout.on("data", (chunk) => output.push(chunk));
    child.stderr.on("data", (chunk) => output.push(chunk));
    child.on("error", (err) => {
      failure = err;
    });
    // Cancellation can signal an error before Java stops writing the temporary files.
    child.once("close", resolve);
  });
  signal.throwIfAborted();
  if (status !== 0 || failure) {
    throw new RpcProtocolError(
      "COMPILE_ERROR",
      Buffer.concat(output).toString().trim() || failure?.message || `Java exited with ${status}`,
    );
  }
}

export async function compileKotlin(code: string, signal: AbortSignal) {
  const dir = await mkdtemp(join(tmpdir(), "muse-eval-"));
  try {
    const { compiler, stdlib, android, d8 } = await androidToolchain();
    const source = join(dir, "Snippet.kt");
    const jar = join(dir, "snippet.jar");
    await writeFile(source, wrapSnippet(code));
    await java(
      [
        "-cp",
        compiler,
        "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
        "-no-jdk",
        "-no-stdlib",
        "-no-reflect",
        "-jvm-target",
        "17",
        "-classpath",
        [android, stdlib].join(delimiter),
        "-d",
        jar,
        source,
      ],
      signal,
    );
    await java(
      [
        "-cp",
        d8,
        "com.android.tools.r8.D8",
        "--min-api",
        "26",
        "--output",
        dir,
        "--lib",
        android,
        "--classpath",
        stdlib,
        jar,
      ],
      signal,
    );
    const files = (await readdir(dir)).filter((name) => name.endsWith(".dex")).sort();
    const dex = await Promise.all(files.map((file) => readFile(join(dir, file), "base64")));
    if (!dex.length) throw new RpcProtocolError("COMPILE_ERROR", "D8 produced no DEX files");
    return dex;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RpcProtocolError) throw error;
    throw new RpcProtocolError("COMPILE_ERROR", `Cannot compile Kotlin snippet: ${error}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
