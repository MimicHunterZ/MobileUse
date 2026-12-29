import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { compileKotlin } from "./kotlin.ts";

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

it("keeps imports and aliases in the snippet file and orders the resulting DEX files", async () => {
  let dir = "";
  let snippet = "";
  let helpers = "";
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
  const blobs = await compileKotlin(imports + body, new AbortController().signal);
  expect(snippet).toContain(
    `${imports}\nfun create(app: android.app.Application, self: kotlin.Any?)`,
  );
  expect(snippet).toContain(`val result = kotlin.run {\n${body}`);
  expect(helpers).toContain("suspend fun callSuspend");
  expect(helpers).not.toContain("android.os.Build");
  expect(blobs.map((blob) => Buffer.from(blob, "base64").toString())).toEqual(["first", "second"]);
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
  ["UnsupportedClassVersionError: unsupported bytecode", "JDK 17+"],
  ["The operation couldn’t be completed. Unable to locate a Java Runtime.", "JDK 17+"],
  ["WARN: Error while reading zip file: sdk/android.jar", "ANDROID_HOME"],
  [
    "exception: java.io.FileNotFoundException: /Java Runtime/android.jar (Permission denied)",
    "ANDROID_HOME",
  ],
  ["exception: org.jetbrains.kotlin.util.FileAnalysisException", "ANDROID_HOME"],
  [
    "Snippet.kt:3:29: error: unresolved reference 'Application'.\nfun create(app: android.app.Application, self: kotlin.Any?): suspend () -> kotlin.Any? {",
    "ANDROID_HOME",
  ],
  [
    "Snippet.kt:6:1: error: unresolved reference 'noSuchMethod'.\nnoSuchMethod(\"Java Runtime\")",
    "",
  ],
  ["Snippet.kt:6:1: error: unresolved reference 'UnsupportedClassVersionError'.", ""],
  ['Snippet.kt:6:1: error: unresolved reference.\nbad("Unable to locate a Java Runtime")', ""],
  ['/tmp/Snippet.kt:6:1: error: unresolved reference.\nbad("Snippet.kt:3:17: error:")', ""],
  [
    '/tmp/Kotlin cache/Snippet.kt:6:1: error: unresolved reference.\nbad("see Snippet.kt:3:17: error:")',
    "",
  ],
  [
    'C:\\Kotlin cache\\Snippet.kt:6:1: error: unresolved reference.\r\nbad("/tmp/Snippet.kt:3:17: error:")',
    "",
  ],
  ["../Kotlin cache/Snippet.kt:6:1: error: unresolved reference.", ""],
  [
    'Snippet.kt:6:1: error: unresolved reference.\nbad("fun create(app: android.app.Application, self: kotlin.Any?): suspend () -> kotlin.Any? {")',
    "",
  ],
])(
  "preserves compiler diagnostics and only adds relevant remedies: %s",
  async (message, remedy) => {
    spawn.mockClear().mockImplementationOnce(() => javaExit(1, message));
    const result = compileKotlin("42", new AbortController().signal);
    await expect(result).rejects.toMatchObject({
      code: "COMPILE_ERROR",
      message: remedy ? expect.stringContaining(remedy) : message,
    });
    await expect(result).rejects.toThrow(message);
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
    message: `Check ANDROID_HOME.\n${message}`,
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
