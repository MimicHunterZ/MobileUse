import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { AndroidEvalParamsSchema, checkSchema } from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

function paths(value: unknown): value is [string, ...string[]] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === "string" && item.length > 0)
  );
}

function parseBuild(text: string) {
  const { compiler, boot, classpath, d8, apkDigests, revision } = JSON.parse(text);
  if (
    !paths(compiler) ||
    !paths(boot) ||
    !paths(classpath) ||
    typeof d8 !== "string" ||
    (revision === undefined
      ? apkDigests !== undefined || classpath.length !== 1 || !compiler.includes(classpath[0])
      : !checkSchema<string[]>(AndroidEvalParamsSchema.properties.apkDigests, apkDigests))
  ) {
    throw new RpcProtocolError("INVALID_ARGS", "Invalid MobileUse eval build profile");
  }
  return { compiler, boot, classpath, d8, apkDigests: apkDigests as string[] | undefined };
}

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

export async function compileKotlin(code: string, build: string | undefined, signal: AbortSignal) {
  if (!build)
    throw new RpcProtocolError(
      "INVALID_ARGS",
      "Set MUSE_EVAL_BUILD or --build to the profile.json from prepareMobileUseEval or prepareDebugMobileUseEval",
    );
  const dir = await mkdtemp(join(tmpdir(), "muse-eval-"));
  try {
    const profile = await readFile(build, "utf8");
    const { compiler, boot, classpath, d8, apkDigests } = parseBuild(profile);
    const source = join(dir, "Snippet.kt");
    const jar = join(dir, "snippet.jar");
    await writeFile(source, wrapSnippet(code));
    await java(
      [
        "-cp",
        compiler.join(delimiter),
        "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
        "-no-stdlib",
        "-no-reflect",
        "-jvm-target",
        "17",
        "-classpath",
        [...boot, ...classpath].join(delimiter),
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
        ...boot.flatMap((file) => ["--lib", file]),
        ...classpath.flatMap((file) => ["--classpath", file]),
        jar,
      ],
      signal,
    );
    if ((await readFile(build, "utf8")) !== profile)
      throw new RpcProtocolError("BUILD_MISMATCH", "Build profile changed during compilation");
    const files = (await readdir(dir)).filter((name) => name.endsWith(".dex")).sort();
    const dex = await Promise.all(files.map((file) => readFile(join(dir, file), "base64")));
    if (!dex.length) throw new RpcProtocolError("COMPILE_ERROR", "D8 produced no DEX files");
    return { dex, ...(apkDigests && { apkDigests }) };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RpcProtocolError) throw error;
    throw new RpcProtocolError("COMPILE_ERROR", `Cannot compile Kotlin snippet: ${error}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
