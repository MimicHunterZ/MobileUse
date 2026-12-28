import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { compileKotlin } from "./kotlin.ts";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("./toolchain.ts", () => ({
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
      expect(args).toContain("org.jetbrains.kotlin.cli.jvm.K2JVMCompiler");
      expect(args).toContain("-XXLanguage:-WrapContinuationForTailCallFunctions");
      const source = args.at(-2);
      const helper = args.at(-1);
      if (!source || !helper) throw new Error("Missing compiler source");
      dir = dirname(source);
      snippet = readFileSync(source, "utf8");
      helpers = readFileSync(helper, "utf8");
      const child = processStub();
      queueMicrotask(() => child.emit("close", 0));
      return child;
    })
    .mockImplementationOnce((_, args: string[]) => {
      expect(args).toContain("com.android.tools.r8.D8");
      expect(args).toContain(join(dir, "snippet.jar"));
      writeFileSync(join(dir, "classes2.dex"), "second");
      writeFileSync(join(dir, "classes.dex"), "first");
      const child = processStub();
      queueMicrotask(() => child.emit("close", 0));
      return child;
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
