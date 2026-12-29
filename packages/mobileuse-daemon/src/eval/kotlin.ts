import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipNestedBlockComment } from "./comments.ts";
import { androidPlatformIssue, androidToolchain } from "./toolchain.ts";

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
    offset = skipNestedBlockComment(code, offset, "Kotlin");
  }
  return offset;
}

const snippetPackage = "io.github.mimichunterz.mobileuse.eval";
const factorySignature =
  "fun create(app: android.app.Application, self: kotlin.Any?): suspend () -> kotlin.Any? {";

// Snippet imports and aliases must not change the types used by the helpers.
const suspendHelpers = `package ${snippetPackage}

import java.lang.reflect.InvocationTargetException
import java.lang.reflect.Method
import kotlin.coroutines.Continuation
import kotlin.coroutines.intrinsics.suspendCoroutineUninterceptedOrReturn

internal suspend fun callSuspend(receiver: Any, name: String): Any? =
    callSuspend(receiver, receiver.javaClass.getMethod(name, Continuation::class.java))

internal suspend fun callSuspend(receiver: Any?, method: Method, vararg args: Any?): Any? {
    require(method.returnType == Any::class.java && method.parameterTypes.lastOrNull() == Continuation::class.java) {
        "Expected a Kotlin suspend method: $method"
    }
    return suspendCoroutineUninterceptedOrReturn<Any?> { continuation ->
        try {
            method.invoke(receiver, *args, continuation)
        } catch (failure: InvocationTargetException) {
            throw failure.targetException
        }
    }
}`;

function wrapSnippet(code: string): string {
  const first = bodyStart(code);
  if (first === code.length)
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Kotlin snippet");
  return `package ${snippetPackage}
${code.slice(0, first)}
${factorySignature}
    suspend fun execute(): kotlin.Any? {
        val result = kotlin.run {
${code.slice(first)}
        }
        return result
    }
    return ::execute
}`;
}

const javaStartupError =
  /UnsupportedClassVersionError:|Unable to locate a Java Runtime|Could not create the Java Virtual Machine/;

async function java(args: string[], signal: AbortSignal, android: string) {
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
    const reason =
      Buffer.concat(output).toString().trim() || failure?.message || `Java exited with ${status}`;
    // K2 echoes user code. A broken platform can also produce a diagnostic on our factory.
    const sourceError = /Snippet\.kt:\d+:\d+: error:/.test(reason);
    let hint = "";
    if (failure || (!sourceError && javaStartupError.test(reason)))
      hint = "Check java on PATH (use JDK 17+).";
    else if (args.includes("com.android.tools.r8.D8")) hint = "Check Android SDK Build Tools (D8).";
    else if (!sourceError || reason.includes(factorySignature))
      hint = await androidPlatformIssue(android, signal);
    throw new RpcProtocolError("COMPILE_ERROR", hint ? `${hint}\n${reason}` : reason);
  }
}

export async function compileKotlin(code: string, signal: AbortSignal, home?: string) {
  const dir = await mkdtemp(join(tmpdir(), "mobileuse-eval-"));
  try {
    const { compiler, stdlib, android, d8 } = await androidToolchain(signal, home);
    const source = join(dir, "Snippet.kt");
    const helpers = join(dir, "SuspendHelpers.kt");
    const jar = join(dir, "snippet.jar");
    await writeFile(source, wrapSnippet(code));
    await writeFile(helpers, suspendHelpers);
    await java(
      [
        "-cp",
        compiler,
        "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
        "-no-jdk",
        "-no-stdlib",
        "-no-reflect",
        "-language-version",
        "2.0",
        "-api-version",
        "2.0",
        "-jvm-target",
        "17",
        "-classpath",
        [android, stdlib].join(delimiter),
        "-d",
        jar,
        source,
        helpers,
      ],
      signal,
      android,
    );
    await java(
      [
        "-cp",
        d8,
        "com.android.tools.r8.D8",
        "--min-api",
        "24",
        "--output",
        dir,
        "--lib",
        android,
        "--classpath",
        stdlib,
        jar,
      ],
      signal,
      android,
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
