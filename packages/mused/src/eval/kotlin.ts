import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { androidToolchain } from "./toolchain.ts";

function bodyStart(code: string): number {
  const header = /\s+|\/\/[^\r\n]*|\/\*|import(?=\s|\/\*)/y;
  let importing = false;
  let offset = 0;
  while (offset < code.length) {
    header.lastIndex = offset;
    const token = header.exec(code)?.[0];
    if (!token) {
      if (!importing) break;
      if (code[offset] === ";") importing = false;
      offset++;
      continue;
    }
    offset = header.lastIndex;
    if (token === "import") importing = true;
    if (/[\n\r]/.test(token)) importing = false;
    if (token !== "/*") continue;
    const delimiters = /\/\*|\*\//g;
    delimiters.lastIndex = offset;
    let depth = 1;
    while (depth) {
      const next = delimiters.exec(code);
      if (!next) throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Kotlin comment");
      depth += next[0] === "/*" ? 1 : -1;
    }
    offset = delimiters.lastIndex;
  }
  return offset;
}

function wrapSnippet(code: string): string {
  const first = bodyStart(code);
  if (first === code.length)
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Kotlin snippet");
  return [
    "package io.github.mimichunterz.mobileuse.eval",
    code.slice(0, first),
    "fun execute(app: android.app.Application, self: Any?): Any? {",
    "val result = kotlin.run {",
    code.slice(first),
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
