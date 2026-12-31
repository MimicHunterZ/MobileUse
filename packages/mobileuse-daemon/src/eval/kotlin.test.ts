import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  compileKotlin,
  hasNonPlatformClasspathError,
  mapSnippetLine,
  rewriteCompileDiagnostics,
  rewriteEvalFailure,
  wrapSnippet,
} from "./kotlin.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("./toolchain.ts", () => ({
  androidPlatformIssue: () => "Check ANDROID_HOME.",
  androidToolchain: () => ({
    compiler: "kotlin.jar",
    android: "android.jar",
    stdlib: "stdlib.jar",
    d8: "d8.jar",
  }),
}));

function processStub() {
  return Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
}

function javaExit(status: number, message = "") {
  const child = processStub();
  queueMicrotask(() => {
    if (message) child.stderr.emit("data", Buffer.from(message));
    child.emit("close", status);
  });
  return child;
}

it("keeps imports and aliases in the snippet file, injects EvalScope helpers, and orders DEX files", async () => {
  let dir = "";
  let snippet = "";
  let helpers = "";
  let helperPath = "";
  const imports = `/* header /* nested */ */
import /* platform */ android.os.Looper /* alias */ as Loop
import android.os.Build as String; import kotlin.coroutines.*
`;
  const body = "val version = String.VERSION.SDK_INT\nlistOf(version, Loop.myLooper())";
  spawn
    .mockImplementationOnce((command, args: string[]) => {
      expect(command).toBe("java");
      expect(args.slice(0, -3)).toEqual([
        "-cp",
        "kotlin.jar",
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
        ["android.jar", "stdlib.jar"].join(delimiter),
        "-d",
      ]);
      const source = args.at(-2);
      const helper = args.at(-1);
      if (!source || !helper) throw new Error("Missing compiler source");
      dir = dirname(source);
      helperPath = helper;
      snippet = readFileSync(source, "utf8");
      helpers = readFileSync(helper, "utf8");
      return javaExit(0);
    })
    .mockImplementationOnce((_, args: string[]) => {
      expect(args).toEqual([
        "-cp",
        "d8.jar",
        "com.android.tools.r8.D8",
        "--min-api",
        "24",
        "--output",
        dir,
        "--lib",
        "android.jar",
        "--classpath",
        "stdlib.jar",
        join(dir, "snippet.jar"),
      ]);
      writeFileSync(join(dir, "classes2.dex"), "second");
      writeFileSync(join(dir, "classes.dex"), "first");
      return javaExit(0);
    });
  const compiled = await compileKotlin(imports + body, new AbortController().signal);
  expect(helperPath.endsWith("EvalHelpers.kt")).toBe(true);
  expect(snippet).toContain(
    `${imports}\nfun create(app: android.app.Application, self: kotlin.Any?)`,
  );
  expect(snippet).toContain(
    "val scope = io.github.mimichunterz.mobileuse.eval.EvalScope(app, self)",
  );
  expect(snippet).toContain(`val result = kotlin.with(scope) {\n${body}`);
  expect(helpers).toContain("internal class EvalScope");
  expect(helpers).toContain("fun prop(");
  expect(helpers).toContain("fun setProp(");
  expect(helpers).toContain("fun call(");
  expect(helpers).toContain("fun callStatic(");
  expect(helpers).toContain("suspend fun callSuspend(");
  expect(helpers).toContain("fun inspect(");
  expect(helpers).toContain("fun methods(");
  expect(helpers).toContain("suspend fun <T> onMain(");
  expect(helpers).toContain("suspend fun <T> onWorker(");
  expect(helpers).not.toContain("android.os.Build");
  expect(compiled.dex.map((blob) => Buffer.from(blob, "base64").toString())).toEqual([
    "first",
    "second",
  ]);
  expect(compiled.lineMap.bodyUserStart).toBe(4);
  expect(existsSync(dir)).toBe(false);
});

it.each([
  ["import android.os.Build\n// empty", "INVALID_ARGS"],
  ["/* first /* nested */", "COMPILE_ERROR"],
])("rejects an incomplete Kotlin file before spawning Java: %s", async (source, code) => {
  spawn.mockClear();
  await expect(compileKotlin(source, new AbortController().signal)).rejects.toMatchObject({ code });
  expect(spawn).not.toHaveBeenCalled();
});

it("waits for compiler close after abort, removes late output, and never runs D8", async () => {
  const start = Promise.withResolvers<string>();
  const controller = new AbortController();
  const child = processStub();
  spawn.mockClear().mockImplementationOnce((_, args: string[], { signal }) => {
    expect(signal).toBe(controller.signal);
    const source = args.at(-2);
    if (!source) throw new Error("Missing compiler source");
    start.resolve(dirname(source));
    return child;
  });
  const result = compileKotlin("42", controller.signal);
  const dir = await start.promise;
  const reason = new Error("cancelled");
  controller.abort(reason);
  child.emit("error", reason);
  writeFileSync(join(dir, "snippet.jar"), "late output");
  child.emit("close", null);
  await expect(result).rejects.toBe(reason);
  expect(spawn).toHaveBeenCalledTimes(1);
  expect(existsSync(dir)).toBe(false);
});

it.each([
  ["UnsupportedClassVersionError: unsupported bytecode", "JDK 17+", undefined],
  ["The operation couldn’t be completed. Unable to locate a Java Runtime.", "JDK 17+", undefined],
  ["WARN: Error while reading zip file: sdk/android.jar", "ANDROID_HOME", undefined],
  [
    "exception: java.io.FileNotFoundException: /Java Runtime/android.jar (Permission denied)",
    "ANDROID_HOME",
    undefined,
  ],
  ["exception: org.jetbrains.kotlin.util.FileAnalysisException", "ANDROID_HOME", undefined],
  [
    "Snippet.kt:3:29: error: unresolved reference 'Application'.\nfun create(app: android.app.Application, self: kotlin.Any?): suspend () -> kotlin.Any? {",
    "ANDROID_HOME",
    "Snippet.kt:3:29: error: unresolved reference 'Application'.",
  ],
  [
    "Snippet.kt:7:1: error: unresolved reference 'noSuchMethod'.\nnoSuchMethod(\"Java Runtime\")",
    "",
    "Snippet.kt:1:1: error: unresolved reference 'noSuchMethod'.\nnoSuchMethod(\"Java Runtime\")",
  ],
  [
    "Snippet.kt:7:1: error: unresolved reference 'UnsupportedClassVersionError'.",
    "",
    "Snippet.kt:1:1: error: unresolved reference 'UnsupportedClassVersionError'.",
  ],
  [
    'Snippet.kt:7:1: error: unresolved reference.\nbad("Unable to locate a Java Runtime")',
    "",
    'Snippet.kt:1:1: error: unresolved reference.\nbad("Unable to locate a Java Runtime")',
  ],
  [
    '/tmp/Snippet.kt:7:1: error: unresolved reference.\nbad("Snippet.kt:3:17: error:")',
    "",
    'Snippet.kt:1:1: error: unresolved reference.\nbad("Snippet.kt:3:17: error:")',
  ],
  [
    '/tmp/Kotlin cache/Snippet.kt:7:1: error: unresolved reference.\nbad("see Snippet.kt:3:17: error:")',
    "",
    'Snippet.kt:1:1: error: unresolved reference.\nbad("see Snippet.kt:3:17: error:")',
  ],
  [
    'C:\\Kotlin cache\\Snippet.kt:7:1: error: unresolved reference.\r\nbad("/tmp/Snippet.kt:3:17: error:")',
    "",
    'Snippet.kt:1:1: error: unresolved reference.\r\nbad("/tmp/Snippet.kt:3:17: error:")',
  ],
  [
    "../Kotlin cache/Snippet.kt:7:1: error: unresolved reference.",
    "",
    "Snippet.kt:1:1: error: unresolved reference.",
  ],
  [
    'Snippet.kt:7:1: error: unresolved reference.\nbad("fun create(app: android.app.Application, self: kotlin.Any?): suspend () -> kotlin.Any? {")',
    "",
    'Snippet.kt:1:1: error: unresolved reference.\nbad("fun create(app: android.app.Application, self: kotlin.Any?): suspend () -> kotlin.Any? {")',
  ],
])(
  "rewrites user diagnostic lines without touching quoted literals and only adds relevant remedies: %s",
  async (message, remedy, expected) => {
    spawn.mockClear().mockImplementationOnce(() => javaExit(1, message));
    const result = compileKotlin("42", new AbortController().signal);
    const expectedText = expected ?? message;
    await expect(result).rejects.toMatchObject({
      code: "COMPILE_ERROR",
      message: remedy ? expect.stringContaining(remedy) : expectedText,
    });
    await expect(result).rejects.toThrow(expectedText);
    expect(spawn).toHaveBeenCalledTimes(1);
  },
);

it("checks the platform on a factory error after imports even without a source echo", async () => {
  const message =
    "Snippet.kt:2:8: error: unresolved import.\r\nSnippet.kt:4:17: error: unresolved reference 'android'.";
  spawn.mockClear().mockImplementationOnce(() => javaExit(1, message));
  const result = compileKotlin("import android.os.Build\r\n42", new AbortController().signal);
  await expect(result).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message:
      "Check ANDROID_HOME.\nSnippet.kt:1:8: error: unresolved import.\r\nSnippet.kt:4:17: error: unresolved reference 'android'.",
  });
});

it("adds platform classpath hint for non-platform imports and androidx references with file labels", async () => {
  const code = "import androidx.recyclerview.widget.RecyclerView\n\nval x = 1\nx";
  const rawError =
    "/tmp/mobileuse-eval-1/Snippet.kt:2:17: error: unresolved reference 'recyclerview'.\nimport androidx.recyclerview.widget.RecyclerView";
  spawn.mockClear().mockImplementationOnce(() => javaExit(1, rawError));

  const err = await compileKotlin(
    code,
    new AbortController().signal,
    undefined,
    "/dir/probe.kt",
  ).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  if (!(err instanceof Error)) throw new Error("Expected COMPILE_ERROR");
  expect(err).toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringContaining(
      "Android eval compiles against android.jar and Kotlin stdlib 2.0 only; access app/AndroidX classes via clazz()/prop()/call().",
    ),
  });
  expect(err.message).toContain("probe.kt:1:17: error: unresolved reference 'recyclerview'.");
});

it("triggers ANDROID_HOME when only a non-start factory line fails, but not when cascaded from a user error", async () => {
  const code =
    "import android.os.Build\n\nval rv = androidx.recyclerview.widget.RecyclerView::class.java\nrv";
  const { lineMap } = wrapSnippet(code, "/dir/probe.kt");

  // Factory-only failure (no user errors): should check ANDROID_HOME.
  spawn
    .mockClear()
    .mockImplementationOnce(() =>
      javaExit(1, `Snippet.kt:${lineMap.factoryEnd}:22: error: unresolved reference 'with'.`),
    );
  await expect(
    compileKotlin(code, new AbortController().signal, undefined, "/dir/probe.kt"),
  ).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message: expect.stringContaining("Check ANDROID_HOME."),
  });

  // User error accompanied by cascaded kotlin.with inference error on factoryEnd: should NOT blame ANDROID_HOME.
  const cascaded = [
    `Snippet.kt:${lineMap.factoryEnd}:29: error: not enough information to infer type argument for 'R'.`,
    `Snippet.kt:${lineMap.bodyRawStart}:19: error: unresolved reference 'recyclerview'.`,
    "val rv = androidx.recyclerview.widget.RecyclerView::class.java",
  ].join("\n");
  spawn.mockClear().mockImplementationOnce(() => javaExit(1, cascaded));
  const err = await compileKotlin(
    code,
    new AbortController().signal,
    undefined,
    "/dir/probe.kt",
  ).catch((e: unknown) => e);
  expect(err).toBeInstanceOf(Error);
  if (!(err instanceof Error)) throw new Error("Expected COMPILE_ERROR");
  expect(err.message).toContain(
    "Android eval compiles against android.jar and Kotlin stdlib 2.0 only",
  );
  expect(err.message).toContain("probe.kt:3:19: error: unresolved reference 'recyclerview'.");
  expect(err.message).not.toContain("Check ANDROID_HOME.");
});

it("does not trigger platform classpath hint for ordinary unresolved symbols or quoted androidx text", async () => {
  const code =
    'import android.os.Build\n\nnoSuchMethod("androidx.recyclerview.widget.RecyclerView")';
  const { lineMap } = wrapSnippet(code);
  const rawError = `Snippet.kt:${lineMap.bodyRawStart}:1: error: unresolved reference 'noSuchMethod'.\nnoSuchMethod("androidx.recyclerview.widget.RecyclerView")`;
  spawn.mockClear().mockImplementationOnce(() => javaExit(1, rawError));

  await expect(compileKotlin(code, new AbortController().signal)).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message:
      "Snippet.kt:3:1: error: unresolved reference 'noSuchMethod'.\nnoSuchMethod(\"androidx.recyclerview.widget.RecyclerView\")",
  });
});

it.each([
  ["Compilation failed", "Check Android SDK Build Tools (D8)."],
  ["UnsupportedClassVersionError: unsupported bytecode", "Check java on PATH (use JDK 17+)."],
])("distinguishes D8 failures from Java startup errors: %s", async (message, hint) => {
  spawn
    .mockClear()
    .mockImplementationOnce(() => javaExit(0))
    .mockImplementationOnce(() => javaExit(1, message));
  await expect(compileKotlin("42", new AbortController().signal)).rejects.toMatchObject({
    code: "COMPILE_ERROR",
    message: `${hint}\n${message}`,
  });
  expect(spawn).toHaveBeenCalledTimes(2);
});

describe("LineMap and diagnostic rewriting", () => {
  it("maps lines accurately with no imports", () => {
    const { lineMap } = wrapSnippet("val a = 1\nval b = 2");
    expect(mapSnippetLine(1, lineMap)).toEqual({ kind: "internal", line: 1 });
    expect(mapSnippetLine(lineMap.factoryStart, lineMap)).toEqual({
      kind: "factory",
      line: lineMap.factoryStart,
    });
    expect(mapSnippetLine(lineMap.bodyRawStart, lineMap)).toEqual({ kind: "user", line: 1 });
    expect(mapSnippetLine(lineMap.bodyRawStart + 1, lineMap)).toEqual({ kind: "user", line: 2 });
    expect(mapSnippetLine(lineMap.bodyRawEnd + 1, lineMap)).toEqual({
      kind: "internal",
      line: lineMap.bodyRawEnd + 1,
    });
    expect(
      rewriteCompileDiagnostics(
        `Snippet.kt:${lineMap.bodyRawEnd + 1}:9: error: expecting '}'.`,
        lineMap,
      ),
    ).toBe(`Snippet.kt:${lineMap.bodyRawEnd + 1}:9: error: expecting '}'.`);
  });

  it("maps lines accurately with multiline comments, CRLF imports, and --file basename", () => {
    const code = [
      "/* comment",
      "   continued */",
      "import android.os.Build",
      "",
      "val x = 1",
      "val y = bad()",
    ].join("\r\n");
    const { lineMap } = wrapSnippet(code, "/workspace/scripts/debug_state.kt");
    expect(lineMap.label).toBe("debug_state.kt");
    // Line 3 in user source is raw line 4 (package is line 1)
    expect(mapSnippetLine(4, lineMap)).toEqual({ kind: "user", line: 3 });
    // Line 5 in user source ("val x = 1") is bodyRawStart
    expect(mapSnippetLine(lineMap.bodyRawStart, lineMap)).toEqual({ kind: "user", line: 5 });
    expect(mapSnippetLine(lineMap.bodyRawStart + 1, lineMap)).toEqual({ kind: "user", line: 6 });

    const rewritten = rewriteCompileDiagnostics(
      `/tmp/x/Snippet.kt:${lineMap.bodyRawStart + 1}:9: error: unresolved reference 'bad'.\nval y = bad("Snippet.kt:99:1: error:")`,
      lineMap,
    );
    expect(rewritten).toBe(
      `debug_state.kt:6:9: error: unresolved reference 'bad'.\nval y = bad("Snippet.kt:99:1: error:")`,
    );

    const runtimeRewritten = rewriteEvalFailure(
      `java.lang.IllegalStateException: fail\n  at com.app.Repo.load(Repo.kt:12)\n  at Snippet.kt:${lineMap.bodyRawStart + 1}\n  at Snippet.kt:${lineMap.factoryStart + 2}\n  at Snippet.kt:1\n  at Snippet.kt:${lineMap.bodyRawEnd + 4}`,
      lineMap,
    );
    expect(runtimeRewritten).toBe(
      "java.lang.IllegalStateException: fail\n  at com.app.Repo.load(Repo.kt:12)\n  at debug_state.kt:6",
    );
  });

  it("detects non-platform imports and androidx body references without false positives", () => {
    const appImport = wrapSnippet("import com.example.Repo\n\nval r = 1").lineMap;
    expect(
      hasNonPlatformClasspathError(
        "Snippet.kt:2:8: error: unresolved reference 'example'.",
        appImport,
      ),
    ).toBe(true);

    const androidImport = wrapSnippet("import android.os.NoSuch\n\nval r = 1").lineMap;
    expect(
      hasNonPlatformClasspathError(
        "Snippet.kt:2:19: error: unresolved reference 'NoSuch'.",
        androidImport,
      ),
    ).toBe(false);

    const androidxBody = wrapSnippet(
      "import android.os.Build\n\nval r = androidx.recyclerview.widget.RecyclerView::class.java",
    ).lineMap;
    expect(
      hasNonPlatformClasspathError(
        `Snippet.kt:${androidxBody.bodyRawStart}:18: error: unresolved reference 'recyclerview'.`,
        androidxBody,
      ),
    ).toBe(true);
  });
});
