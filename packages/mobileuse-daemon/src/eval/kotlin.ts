import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, delimiter, join } from "node:path";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { skipNestedBlockComment } from "./comments.ts";
import { evalHelpersSource, snippetPackage } from "./kotlin-helpers.ts";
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

const LINE_BREAK = /\r\n?|\n/;

function countLineBreaks(text: string): number {
  return text.split(LINE_BREAK).length - 1;
}

export interface LineMap {
  readonly label: string;
  readonly importRawStart: number;
  readonly importRawEnd: number;
  readonly factoryStart: number;
  readonly factoryEnd: number;
  readonly bodyRawStart: number;
  readonly bodyRawEnd: number;
  readonly bodyUserStart: number;
  readonly userLines: readonly string[];
}

export type MappedLine = {
  readonly kind: "user" | "factory" | "internal";
  readonly line: number;
};

export interface CompiledKotlin {
  readonly dex: string[];
  readonly lineMap: LineMap;
}

const FACTORY_LINES = [
  "fun create(app: android.app.Application, self: kotlin.Any?): suspend () -> kotlin.Any? {",
  `    val scope = ${snippetPackage}.EvalScope(app, self)`,
  "    suspend fun execute(): kotlin.Any? {",
  "        val result = kotlin.with(scope) {",
] as const;

function snippetLabel(file?: string): string {
  if (!file) return "Snippet.kt";
  const name = basename(file.replaceAll("\\", "/"));
  return name || "Snippet.kt";
}

export function wrapSnippet(code: string, file?: string): { snippet: string; lineMap: LineMap } {
  const first = bodyStart(code);
  if (first === code.length)
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Kotlin snippet");
  const importsPart = code.slice(0, first);
  const bodyPart = code.slice(first);
  const header = `package ${snippetPackage}\n${importsPart}\n`;
  const importLineBreaks = countLineBreaks(importsPart);
  const importRawStart = 2;
  const importRawEnd = first > 0 ? 2 + importLineBreaks : 1;
  const factoryStart = header.split(LINE_BREAK).length;
  const factoryEnd = factoryStart + FACTORY_LINES.length - 1;
  const bodyRawStart = factoryEnd + 1;
  const bodyRawEnd = bodyRawStart + countLineBreaks(bodyPart);
  const bodyUserStart = 1 + importLineBreaks;
  const snippet = `${header}${FACTORY_LINES.join("\n")}
${bodyPart}
        }
        return result
    }
    return ::execute
}`;
  return {
    snippet,
    lineMap: {
      label: snippetLabel(file),
      importRawStart,
      importRawEnd,
      factoryStart,
      factoryEnd,
      bodyRawStart,
      bodyRawEnd,
      bodyUserStart,
      userLines: code.split(LINE_BREAK),
    },
  };
}

export function mapSnippetLine(rawLine: number, lineMap: LineMap): MappedLine {
  if (rawLine >= lineMap.importRawStart && rawLine <= lineMap.importRawEnd) {
    return { kind: "user", line: rawLine - 1 };
  }
  if (rawLine >= lineMap.factoryStart && rawLine <= lineMap.factoryEnd) {
    return { kind: "factory", line: rawLine };
  }
  if (rawLine >= lineMap.bodyRawStart && rawLine <= lineMap.bodyRawEnd) {
    return { kind: "user", line: lineMap.bodyUserStart + (rawLine - lineMap.bodyRawStart) };
  }
  return { kind: "internal", line: rawLine };
}

const mainClass = {
  kotlin: "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
  d8: "com.android.tools.r8.D8",
};

type CompileStage =
  | { tool: "kotlin"; classpath: string; android: string; lineMap: LineMap }
  | { tool: "d8"; classpath: string };

const checkJava = "Check java on PATH (use JDK 17+).";
const nonPlatformHint =
  "Android eval compiles against android.jar and Kotlin stdlib 2.0 only; access app/AndroidX classes via clazz()/prop()/call().";
const javaStartupError =
  /UnsupportedClassVersionError:|Unable to locate a Java Runtime|Could not create the Java Virtual Machine/;
// K2 echoes user code, including quoted strings that look like diagnostic paths.
const SNIPPET_ERROR_PATTERN = String.raw`^(?:[^"\r\n]*[\\/])?Snippet\.kt:(\d+):(\d+): error:(.*)$`;
const snippetError = new RegExp(SNIPPET_ERROR_PATTERN, "gm");
const snippetErrorLine = new RegExp(SNIPPET_ERROR_PATTERN);
const snippetDiagnosticPrefix = /^(?:[^"\r\n]*[\\/])?Snippet\.kt:(\d+):(\d+):/gm;
const runtimeSnippetFrame = /\bSnippet\.kt:(\d+)\b/g;

const PLATFORM_IMPORT_ROOTS = new Set(["android", "dalvik", "java", "javax", "kotlin"]);
const UNRESOLVED_REFERENCE = /unresolved reference/i;
const ANDROIDX_UNRESOLVED = /unresolved reference\b[^.\r\n]*[':\s]androidx\b/i;
const IMPORT_ROOT_PATTERN = /\bimport\s+(?:\/\*[\s\S]*?\*\/\s*)*([A-Za-z_][A-Za-z0-9_]*)\./;

export function rewriteCompileDiagnostics(reason: string, lineMap: LineMap): string {
  return reason.replace(snippetDiagnosticPrefix, (match, rawLineText: string, col: string) => {
    const mapped = mapSnippetLine(Number(rawLineText), lineMap);
    if (mapped.kind !== "user") return match;
    return `${lineMap.label}:${mapped.line}:${col}:`;
  });
}

const runtimeSnippetFrameLine = /^\s*at Snippet\.kt:(\d+)\s*$/;

export function rewriteEvalFailure(message: string, lineMap: LineMap): string {
  const lines = message.split(LINE_BREAK);
  const output: string[] = [];
  for (const line of lines) {
    const frameMatch = runtimeSnippetFrameLine.exec(line);
    if (frameMatch) {
      const mapped = mapSnippetLine(Number(frameMatch[1]), lineMap);
      if (mapped.kind !== "user") continue;
      const rewritten = `  at ${lineMap.label}:${mapped.line}`;
      if (output.at(-1) !== rewritten) output.push(rewritten);
      continue;
    }
    output.push(
      line.replace(runtimeSnippetFrame, (match, rawLineText: string) => {
        const mapped = mapSnippetLine(Number(rawLineText), lineMap);
        if (mapped.kind !== "user") return match;
        return `${lineMap.label}:${mapped.line}`;
      }),
    );
  }
  return output.join("\n");
}

function stripQuotedLiterals(sourceLine: string): string {
  return sourceLine.replace(/"(?:\\.|[^"\\])*"/g, '""');
}

export function hasNonPlatformClasspathError(reason: string, lineMap: LineMap): boolean {
  const lines = reason.split(LINE_BREAK);
  for (let i = 0; i < lines.length; i++) {
    const match = snippetErrorLine.exec(lines[i] ?? "");
    if (!match) continue;
    const rawLine = Number(match[1]);
    const detail = match[3] ?? "";
    const mapped = mapSnippetLine(rawLine, lineMap);
    if (mapped.kind !== "user") continue;
    if (!UNRESOLVED_REFERENCE.test(detail)) continue;

    const userLine = lineMap.userLines[mapped.line - 1] ?? "";
    const echoLine = lines[i + 1] ?? "";
    const nextIsDiagnostic = snippetErrorLine.test(echoLine);
    const echo = nextIsDiagnostic ? "" : echoLine;

    if (rawLine >= lineMap.importRawStart && rawLine <= lineMap.importRawEnd) {
      const importMatch = IMPORT_ROOT_PATTERN.exec(userLine) ?? IMPORT_ROOT_PATTERN.exec(echo);
      const root = importMatch?.[1];
      if (root && !PLATFORM_IMPORT_ROOTS.has(root)) return true;
    }

    if (ANDROIDX_UNRESOLVED.test(detail)) return true;
    if (
      /\bandroidx\.[A-Za-z_]/.test(stripQuotedLiterals(userLine)) ||
      /\bandroidx\.[A-Za-z_]/.test(stripQuotedLiterals(echo))
    ) {
      return true;
    }
  }
  return false;
}

async function compilerHint(stage: CompileStage, reason: string, signal: AbortSignal) {
  const errors = stage.tool === "kotlin" ? [...reason.matchAll(snippetError)] : [];
  if (!errors.length && javaStartupError.test(reason)) return checkJava;
  if (stage.tool === "d8") return "Check Android SDK Build Tools (D8).";
  const hasFactoryStart = errors.some(([, line]) => Number(line) === stage.lineMap.factoryStart);
  const hasUserError = errors.some(
    ([, line]) => mapSnippetLine(Number(line), stage.lineMap).kind === "user",
  );
  const hasAnyFactoryError = errors.some(
    ([, line]) => mapSnippetLine(Number(line), stage.lineMap).kind === "factory",
  );
  if (!errors.length || hasFactoryStart || (hasAnyFactoryError && !hasUserError)) {
    return androidPlatformIssue(stage.android, signal);
  }
  if (hasNonPlatformClasspathError(reason, stage.lineMap)) return nonPlatformHint;
  return "";
}

async function runJava(stage: CompileStage, args: string[], signal: AbortSignal) {
  signal.throwIfAborted();
  const output: Buffer[] = [];
  let failure: Error | undefined;
  const status = await new Promise<number | null>((resolve) => {
    const command = ["-cp", stage.classpath, mainClass[stage.tool], ...args];
    const child = spawn("java", command, { signal, stdio: ["ignore", "pipe", "pipe"] });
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
    const rawReason =
      Buffer.concat(output).toString().trim() || failure?.message || `Java exited with ${status}`;
    const hint = failure ? checkJava : await compilerHint(stage, rawReason, signal);
    const reason =
      stage.tool === "kotlin" ? rewriteCompileDiagnostics(rawReason, stage.lineMap) : rawReason;
    throw new RpcProtocolError("COMPILE_ERROR", hint ? `${hint}\n${reason}` : reason);
  }
}

export async function compileKotlin(
  code: string,
  signal: AbortSignal,
  home?: string,
  file?: string,
): Promise<CompiledKotlin> {
  const dir = await mkdtemp(join(tmpdir(), "mobileuse-eval-"));
  try {
    const { compiler, stdlib, android, d8 } = await androidToolchain(signal, home);
    const source = join(dir, "Snippet.kt");
    const helpers = join(dir, "EvalHelpers.kt");
    const jar = join(dir, "snippet.jar");
    const { snippet, lineMap } = wrapSnippet(code, file);
    await writeFile(source, snippet);
    await writeFile(helpers, evalHelpersSource);
    await runJava(
      { tool: "kotlin", classpath: compiler, android, lineMap },
      [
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
    );
    await runJava(
      { tool: "d8", classpath: d8 },
      ["--min-api", "24", "--output", dir, "--lib", android, "--classpath", stdlib, jar],
      signal,
    );
    const files = (await readdir(dir)).filter((name) => name.endsWith(".dex")).sort();
    const dex = await Promise.all(files.map((dexFile) => readFile(join(dir, dexFile), "base64")));
    if (!dex.length) throw new RpcProtocolError("COMPILE_ERROR", "D8 produced no DEX files");
    return { dex, lineMap };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof RpcProtocolError) throw error;
    throw new RpcProtocolError("COMPILE_ERROR", `Cannot compile Kotlin snippet: ${error}`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
