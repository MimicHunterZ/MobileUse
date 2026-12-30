import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, expectTypeOf, it, onTestFinished } from "vitest";
import type { MobileUse } from "./code-mode/api.ts";

const bin = join(import.meta.dirname, "bin.ts");

function run(args: string[], input?: string, cwd?: string) {
  const home = join(tmpdir(), randomUUID());
  const result = spawnSync(process.execPath, [bin, "run", ...args], {
    input,
    cwd,
    env: { ...process.env, MOBILEUSE_HOME: home },
    encoding: "utf8",
    timeout: 5000,
  });
  expect(result.error).toBeUndefined();
  expect(existsSync(home)).toBe(false);
  const envelope = JSON.parse(result.stdout);
  expect(envelope).toMatchObject({ command: "run", meta: { schema: "mobileuse.v1" } });
  return { envelope, status: result.status, stdout: result.stdout, stderr: result.stderr };
}

it("executes typed inline code in a fresh process with the CLI as parent", () => {
  const code = `
    const previous = globalThis.value
    const value: number = await Promise.resolve(42)
    globalThis.value = value
    return { previous: previous ?? null, value, pid: process.pid, parent: process.ppid }
  `;
  const first = run([code]);
  expect(first.status).toBe(0);
  expect(first.envelope).toMatchObject({ ok: true, data: { previous: null, value: 42 } });
  expect(first.envelope.data.parent).not.toBe(process.pid);
  const second = run([code]);
  expect(second.envelope.data.previous).toBeNull();
  expect(second.envelope.data.pid).not.toBe(first.envelope.data.pid);
});

it("reads multiline TypeScript from stdin and keeps logs out of a large JSON response", () => {
  const result = run(
    [],
    `
    const first: string = await Promise.resolve("x")
    console.log("trace")
    process.stdout.write("progress")
    return [first.repeat(256 * 1024), false]
  `,
  );
  expect(result.status).toBe(0);
  expect(result.stderr).toBe("trace\nprogress");
  expect(result.envelope.data).toEqual(["x".repeat(256 * 1024), false]);
});

it.each([
  ["const result: number = 'done'; return result", "done"],
  ["await Promise.resolve(42)", null],
] as const)("starts the bundled worker and returns the explicit value for %s", (source, data) => {
  const result = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "../dist/bin.mjs"), "run", source],
    {
      cwd: tmpdir(),
      encoding: "utf8",
    },
  );
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ command: "run", ok: true, data });
});

it.each([
  ["<stdin>", "const x = ;", "SyntaxError", 11],
  ["<inline>", 'throw new TypeError("broken")', "TypeError", 7],
  ["<inline>", 'Promise.reject(new Error("late")); return 8', "Error", 16],
] as const)(
  "locates an uncaught failure at the original %s statement %s",
  (source, body, name, column) => {
    const script = `const x0: number = await Promise.resolve(0)\n${body}`;
    const { envelope, status } = source === "<stdin>" ? run([], script) : run([script]);
    expect(status).not.toBe(0);
    expect(envelope).toMatchObject({
      ok: false,
      error: {
        message: expect.any(String),
        data: { source, name, line: 2, column, stack: expect.stringContaining(`${source}:2`) },
      },
    });
  },
);

it.each([
  'return JSON.parse("invalid json")',
  'return { get value() { throw new SyntaxError("getter") } }',
  'Promise.reject(new SyntaxError("late"))',
])("reports a runtime SyntaxError as a script exception for %s", (body) => {
  const result = run([`console.log("running")\n${body}`]);
  expect(result.stderr).toBe("running\n");
  expect(result.status).toBe(1);
  expect(result.envelope.error).toMatchObject({
    code: "INTERNAL",
    data: { name: "SyntaxError", line: 2 },
  });
});

it("keeps the worker result separate from application IPC messages", () => {
  const { status, envelope } = run([
    'process.send("ready"); process.send({ record: {}, index: 0 }); return 42',
  ]);
  expect(status).toBe(0);
  expect(envelope).toMatchObject({ ok: true, data: 42 });
});

it("rejects IPC results containing more than one JSON value", () => {
  const { status, envelope } = run([
    `const payload = { ok: true, json: 'null, "ok": false' }
    await new Promise(resolve => process.send({ type: "mobileuse.run", payload }, resolve))
    process.exit(0)`,
  ]);
  expect(status).toBe(1);
  expect(envelope.error).toMatchObject({ code: "INTERNAL", message: "Invalid script JSON result" });
});

it.each([false, true])("preserves raw JSON numbers with pretty=%s", (pretty) => {
  const code = `return { ids: [JSON.rawJSON("9007199254740993"), JSON.rawJSON("1e400")], text: "$&" }`;
  const { status, stdout, envelope } = run(pretty ? [code, "--pretty"] : [code]);
  expect(status).toBe(0);
  expect(envelope.data.text).toBe("$&");
  expect(stdout).toContain(
    pretty
      ? '    "ids": [\n      9007199254740993,\n      1e400\n    ]'
      : '"ids":[9007199254740993,1e400]',
  );
});

it("preserves lone UTF-16 surrogates in raw JSON strings on UTF-8 stdout", () => {
  const code = String.raw`return JSON.rawJSON('"\uD800😀\uDFFF"')`;
  const { status, stdout, envelope } = run([code]);
  expect(status).toBe(0);
  expect(envelope.data.charCodeAt(0)).toBe(0xd800);
  expect(envelope.data.charCodeAt(3)).toBe(0xdfff);
  expect(stdout).toContain("😀");
});

it("serializes a deeply nested script value once with JSON property and array semantics", () => {
  const { status, envelope, stdout } = run([
    `
    let calls = 0
    const boxed = new Number(5)
    boxed.toJSON = function() { if (++calls !== 1) throw Error("repeated toJSON"); return this }
    let tree = {
      leaf: JSON.rawJSON("9007199254740993"), find() {}, date: new Date(0), items: [, undefined, () => 1]
    }
    for (let i = 0; i < 6000; i++) tree = { children: [tree] }
    return {
      boxed,
      get tree() { if (++calls !== 2) throw Error("repeated getter"); return tree },
      value: { toJSON(key) { return key } },
      get calls() { return calls }
    }
  `,
  ]);
  expect(status).toBe(0);
  expect(envelope.data.boxed).toBe(5);
  expect(envelope.data.calls).toBe(2);
  expect(envelope.data.value).toBe("value");
  let node = envelope.data.tree;
  for (let i = 0; i < 6000; i++) node = node.children[0];
  expect(stdout).toContain('"leaf":9007199254740993');
  expect(node).toEqual({
    leaf: expect.any(Number),
    date: "1970-01-01T00:00:00.000Z",
    items: [null, null, null],
  });
});

it("rejects a method returned without calling it", () => {
  const { status, envelope } = run(["return mobileuse.devices"]);
  expect(status).toBe(1);
  expect(envelope).toMatchObject({ ok: false, error: { data: { name: "TypeError" } } });
});

it("reports a rejected command started by a result getter", () => {
  const { status, envelope } = run([
    'return { get count() { mobileuse.input.tap("@0"); return 1 } }',
  ]);
  expect(status).toBe(2);
  expect(envelope.error).toMatchObject({
    code: "INVALID_ARGS",
    data: {
      delivery: "not_sent",
      commands: [{ command: "tap", status: "failed", data: { delivery: "not_sent" } }],
    },
  });
});

it("reports a script that exits before posting a result", () => {
  const { envelope, status } = run(["process.exit(1)"]);
  expect(status).toBe(1);
  expect(envelope).toMatchObject({
    ok: false,
    error: { code: "INTERNAL", data: { source: "<inline>", exitCode: 1 } },
  });
});

it.skipIf(process.platform === "win32")("reaps an active worker on cancellation", async () => {
  const child = spawn(process.execPath, [
    bin,
    "run",
    "console.error(process.pid); await new Promise(resolve => setTimeout(resolve, 10000))",
    "--timeout",
    "1ms",
  ]);
  const exited = once(child, "exit");
  const [pid] = await once(child.stderr, "data");
  const worker = Number(pid);
  expect(worker).toBeGreaterThan(1);
  child.kill("SIGTERM");
  await exited;
  expect(() => process.kill(worker, 0)).toThrow(/ESRCH/);
});

it("attributes an incomplete expression to the end of the original script", () => {
  const result = run(["const x ="]);
  expect(result.envelope.error.data).toMatchObject({ source: "<inline>", line: 1, column: 10 });
});

it("drains script logs to stderr before releasing a worker with an active timer", () => {
  const result = run(['setInterval(() => {}, 1000); process.stdout.write("x".repeat(512 * 1024))']);
  expect(result.status).toBe(0);
  expect(result.stderr.length).toBe(512 * 1024);
  expect(result.envelope.data).toBeNull();
});

function scriptFile(code: string) {
  const file = join(
    tmpdir(),
    `mobileuse ${randomUUID()}${process.platform === "win32" ? "" : ":94"}.ts`,
  );
  writeFileSync(file, code);
  onTestFinished(() => unlinkSync(file));
  return file;
}

it("executes typed code from --file with top-level await and return", () => {
  const file = scriptFile("const n: number = await Promise.resolve(17)\nreturn n");
  const result = run(["--file", file], "throw new Error('unexpected stdin')");
  expect(result.envelope).toMatchObject({ ok: true, data: 17 });
  expect(result.status).toBe(0);
});

it("rejects conflicting sources before executing either script", () => {
  const result = run(["return 1", "--file", scriptFile("return 2")]);
  expect(result.status).toBe(2);
  expect(result.envelope).toMatchObject({ ok: false, error: { code: "INVALID_ARGS" } });
});

it("identifies an unreadable script before launching the worker", () => {
  const file = join(tmpdir(), randomUUID());
  const result = run(["--file", file]);
  expect(result.envelope).toMatchObject({
    ok: false,
    error: { code: "INVALID_ARGS", data: { source: file } },
  });
  expect(result.status).toBe(2);
});

it("resolves static imports from cwd for inline and stdin, and the script directory for files", () => {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse scripts "));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  symlinkSync(join(import.meta.dirname, "../node_modules"), join(dir, "node_modules"), "junction");
  writeFileSync(join(dir, "helper.ts"), "let n: number = 0; export const next = () => ++n");
  const script = `import { basename } from "node:path"
import type { Missing } from "./types.ts"
import {
  next
} from "./helper.ts"
import { parse } from "yaml"
const data: Missing = await Promise.resolve(parse("answer: 42"))
return [basename("/a/b"), next(), data.answer]`;
  const file = join(dir, "task.ts");
  writeFileSync(file, script);
  for (const result of [
    run([script], undefined, dir),
    run([], script, dir),
    run(["--file", file], undefined, tmpdir()),
    run(["--file", file], undefined, tmpdir()),
  ]) {
    expect(result.envelope).toMatchObject({ ok: true, data: ["b", 1, 42] });
    expect(result.status).toBe(0);
  }
});

function runWithImport(name: string, code: string) {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-import-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const main = join(dir, "main.ts");
  const attributes = name.endsWith(".json") ? ' with { type: "json" }' : "";
  writeFileSync(main, `import "./${name}"${attributes}`);
  writeFileSync(join(dir, name), code);
  return run(["--file", main]);
}

it.each([
  ["init.mjs", 'await Promise.resolve(); JSON.parse("invalid")'],
  ["parse.mjs", 'const { parse } = JSON; parse("invalid")'],
  ["init.ts", 'throw new SyntaxError("invalid")'],
  ["init.cjs", 'JSON.parse("invalid")'],
  [
    "message.cjs",
    String.raw`throw new SyntaxError("invalid\n    at wrapSafe (node:internal/modules/cjs/loader:1:2)")`,
  ],
  ["nostack.cjs", 'throw Object.assign(new SyntaxError("invalid"), { stack: undefined })'],
])("reports a SyntaxError during initialization of %s as a runtime failure", (name, body) => {
  const result = runWithImport(name, `console.log("init ran"); ${body}`);
  expect(result.stderr).toBe("init ran\n");
  expect(result.status).toBe(1);
  expect(result.envelope.error).toMatchObject({ code: "INTERNAL", data: { name: "SyntaxError" } });
});

it.each(["bad.ts", "bad.mjs", "bad.cjs"])("reports syntax errors compiling %s", (name) => {
  const result = runWithImport(name, "const invalid = ;");
  expect(result.status).toBe(2);
  expect(result.envelope.error.code).toBe("COMPILE_ERROR");
});

it("reports malformed JSON in a static import as a compile error", () => {
  const result = runWithImport("bad.json", "{x:1}");
  expect(result.status).toBe(2);
  expect(result.envelope.error.code).toBe("COMPILE_ERROR");
});

it("reports non-erasable TypeScript as a compile error in strip-only mode", () => {
  const result = run(["enum X { A, B }", "--pretty"]);
  expect(result.status).toBe(2);
  expect(result.envelope.error).toMatchObject({
    code: "COMPILE_ERROR",
    data: { source: "<inline>", name: "SyntaxError", line: 1, column: 1, commands: [] },
  });
});

it("reports a duplicate declaration during module compilation", () => {
  const result = run(["const x = 1; const x = 2"]);
  expect(result.status).toBe(2);
  expect(result.envelope.error.code).toBe("COMPILE_ERROR");
});

it("locates a missing named export in its original multiline declaration", () => {
  const file = scriptFile('import {\n  missing\n} from "node:path"\nreturn missing');
  const result = run(["--file", file]);
  expect(result.envelope.error.code).toBe("COMPILE_ERROR");
  expect(result.envelope.error.data).toMatchObject({
    source: file,
    line: 2,
    column: 3,
    stack: expect.stringContaining(`${file}:2`),
  });
});

it("locates a missing module at its value import, skipping an erased type import", () => {
  const result = run(
    [],
    'import type { T } from "./missing.ts"\n  import "./missing.ts"\nreturn 42',
  );
  expect(result.status).toBe(1);
  expect(result.envelope.error).toMatchObject({
    message: expect.stringContaining("missing.ts"),
    data: { source: "<stdin>", line: 2, column: 3, stack: expect.stringContaining("<stdin>:2:3") },
  });
});

it.each(['import "node:missing"', 'import data from "./package.json"'])(
  "locates a static load or link error for %s",
  (statement) => {
    const result = run(
      [`import "node:path"\n  ${statement}`],
      undefined,
      join(import.meta.dirname, ".."),
    );
    expect(result.status).toBe(1);
    expect(result.envelope.error.data).toMatchObject({
      source: "<inline>",
      line: 2,
      column: 3,
      stack: expect.stringContaining("<inline>:2:3"),
    });
  },
);

it("reports malformed TypeScript after imports at its original location", () => {
  const result = run(['import "node:path"\nconst = (']);
  expect(result.envelope.error).toMatchObject({
    code: "COMPILE_ERROR",
    data: { source: "<inline>", line: 2, column: 7 },
  });
});

it("keeps the original column after a same-line import in a file with a numeric suffix", () => {
  const file = scriptFile('import "node:path"; throw new TypeError("bad task")');
  const result = run(["--file", file]);
  expect(result.envelope.error.data).toMatchObject({
    source: file,
    line: 1,
    column: 27,
    stack: expect.stringContaining(`${file}:1:27`),
  });
});

it("exposes the validated receipt fields for each input action", () => {
  type Input = MobileUse["input"];
  type Receipt<A extends keyof Input> = Awaited<ReturnType<Input[A]>>;
  type Point = { x: number; y: number };
  expectTypeOf<Receipt<"key">>().toExtend<{ key: string }>();
  expectTypeOf<Receipt<"type">>().toExtend<{ action: "type"; via: "sdk" }>();
  expectTypeOf<Receipt<"fill">>().toExtend<{ action: "fill"; via: "sdk" }>();
  expectTypeOf<Receipt<"tap" | "doubletap" | "longpress">>().toExtend<{ point: Point }>();
  expectTypeOf<Receipt<"swipe" | "drag">>().toExtend<{ point: Point; end: Point }>();
});

it("accepts per-command timeouts in script options", () => {
  type Options =
    | Parameters<MobileUse["find" | "apps" | "lock" | "unlock"]>[0]
    | Parameters<MobileUse["locate"]>[1];
  expectTypeOf<NonNullable<Options>["timeout"]>().toEqualTypeOf<string | undefined>();
});

it("infers snapshot node and waitFor return types accurately", () => {
  type TreeSnapshot = Awaited<ReturnType<MobileUse["tree"]>>;
  type Node = TreeSnapshot["tree"][number];
  expectTypeOf<Node["ref"]>().toEqualTypeOf<string>();
  expectTypeOf<Node["parent"]>().toEqualTypeOf<Node | undefined>();
  expectTypeOf<Node["children"]>().toEqualTypeOf<readonly Node[]>();
  expectTypeOf<ReturnType<TreeSnapshot["find"]>>().toEqualTypeOf<Node[]>();
  expectTypeOf<ReturnType<Node["find"]>>().toEqualTypeOf<Node[]>();
  expectTypeOf<ReturnType<Node["closest"]>>().toEqualTypeOf<Node | undefined>();

  const check = (api: MobileUse) => {
    const waitBool = api.waitFor((s) => s.find({ testId: "loading" }).length === 0);
    const waitNode = api.waitFor(async (s) => {
      const [first] = s.find({ testId: "item" });
      return first ?? false;
    });
    const waitMatches = api.waitFor((s) => s.find({ className: "Card" }), undefined);
    expectTypeOf(waitBool).resolves.toEqualTypeOf<true>();
    expectTypeOf(waitNode).resolves.toEqualTypeOf<Node>();
    expectTypeOf(waitMatches).resolves.toEqualTypeOf<Node[]>();
  };
  expect(check).toBeTypeOf("function");
});

it("rejects invalid waitFor arguments before connecting", () => {
  const script = `
    const failures = []
    for (const invoke of [
      () => mobileuse.waitFor(),
      () => mobileuse.waitFor("not-a-fn"),
      () => mobileuse.waitFor(() => true, null),
      () => mobileuse.waitFor(() => true, {}, {}),
      () => mobileuse.waitFor(() => true, { timeout: 1000 }),
      () => mobileuse.waitFor(() => true, { timeout: null }),
      () => mobileuse.waitFor(() => true, { interval: 250 }),
      () => mobileuse.waitFor(() => true, { interval: "0ms" }),
      () => mobileuse.waitFor(() => true, { signal: {} }),
      () => mobileuse.waitFor(() => true, { ref: undefined }),
      () => mobileuse.waitFor(() => true, { unknownOption: true }),
    ]) {
      try {
        await invoke()
      } catch (error) {
        failures.push(error.code)
      }
    }
    return failures
  `;
  expect(run([script]).envelope.data).toEqual(Array(11).fill("INVALID_ARGS"));
});

it("rejects non-record options before inheriting a default input target", () => {
  const script = `
    async function target() { return { lock: "other", app: "com.example.other" } }
    const failures = []
    for (const options of [
      target(),
      new Map(Object.entries(await target())),
      Object.defineProperty({}, "then", { value() {} }),
      new (class Options {})(),
    ]) {
      try { await mobileuse.input.key("ENTER", options) }
      catch (error) { failures.push({ code: error.code, ...error.data }) }
    }
    return failures
  `;
  expect(run(["--lock", "default", script]).envelope.data).toEqual(
    Array(4).fill({ code: "INVALID_ARGS", delivery: "not_sent" }),
  );
});

it("rejects an explicit undefined subtree reference before requesting a global tree", () => {
  const { envelope, status } = run([
    "const matches = []; return await mobileuse.tree({ ref: matches[0]?.ref })",
  ]);
  expect(status).toBe(2);
  expect(envelope.error).toMatchObject({
    code: "INVALID_ARGS",
    data: { commands: [{ command: "tree", status: "failed", code: "INVALID_ARGS" }] },
  });
});

it("rejects extra script arguments before using an unintended target", () => {
  const script = `
    const { tap, doubletap, longpress, swipe, drag, key } = mobileuse.input
    const other = { device: "elsewhere" }
    const failures = []
    for (const invoke of [
      () => mobileuse.devices(other), () => mobileuse.locks(other),
      () => mobileuse.apps({}, other), () => mobileuse.lock({}, other), () => mobileuse.unlock({}, other),
      () => mobileuse.tree({}, other), () => mobileuse.find({ text: "ok" }, other),
      () => mobileuse.locate("@1", {}, other), () => mobileuse.eval({ code: "1" }, other),
      () => tap("@1", {}, other), () => doubletap("@1", {}, other),
      () => longpress("@1", {}, other), () => swipe("up", {}, other),
      () => swipe("@1", "up", {}, other), () => drag("@1", "@2", {}, other),
      () => key("ENTER", {}, other),
    ]) {
      try { await invoke() }
      catch (error) { failures.push({ code: error.code, ...error.data }) }
    }
    return failures
  `;
  expect(run([script]).envelope.data).toEqual([
    ...Array(8).fill({ code: "INVALID_ARGS" }),
    { code: "INVALID_ARGS", execution: "not_started" },
    ...Array(7).fill({ code: "INVALID_ARGS", delivery: "not_sent" }),
  ]);
});

it("rejects invalid tap targets before sending any input", () => {
  const script = `
    const failures = []
    for (const target of [
      null, "@0", {ref: "@1"}, {ref: "@1", x: 10, y: 20}, {x: 1}, {x: "10", y: 5}, {x: -1, y: 10},
    ]) {
      try {
        await mobileuse.input.tap(target)
      } catch (error) {
        failures.push({code: error.code, ...error.data})
      }
    }
    return failures
  `;
  expect(run([script]).envelope.data).toEqual(
    Array(7).fill({ code: "INVALID_ARGS", delivery: "not_sent" }),
  );
});

it("rejects ambiguous eval sources and missing bindings before connecting", () => {
  const { envelope, status } = run([
    `
    const errors = []
    for (const options of [
      { target: undefined, code: "1 + 1" },
      { target: "1 + 1" },
      { target: "@0", code: "1 + 1" },
      { code: "@2", file: "missing.kt" },
      { code: 1 },
      { code: "1", thread: "invalid" }
    ]) {
      try { await mobileuse.eval(options) }
      catch (error) { errors.push({ code: error.code, data: error.data }) }
    }
    return errors
  `,
  ]);
  expect(status).toBe(0);
  expect(envelope.data).toEqual(
    Array(6).fill({ code: "INVALID_ARGS", data: { execution: "not_started" } }),
  );
});

it("rejects invalid doubletap intervals before connecting", () => {
  const script = `
    const failures = []
    for (const interval of [0, -1, 1.5, "100ms", 2147483648]) {
      try {
        await mobileuse.input.doubletap("@1", { interval })
      } catch (error) {
        failures.push({ code: error.code, ...error.data })
      }
    }
    return failures
  `;
  expect(run([script]).envelope.data).toEqual(
    Array(5).fill({ code: "INVALID_ARGS", delivery: "not_sent" }),
  );
});

it("reports invalid gesture combinations and keys as not sent before connecting", () => {
  const script = `
    const { longpress, swipe, drag, key } = mobileuse.input
    const point = { x: 20, y: 30 }
    const failures = []
    for (const invoke of [
      () => longpress("@1", { duration: 0 }),
      () => swipe("up", 5),
      () => swipe("@1", point),
      () => swipe(point, "20,30"),
      () => swipe(point, "30,40", { distance: 0.25 }),
      () => swipe("@1", "down", { distance: 1.5 }),
      () => drag("@1", "@1"),
      () => drag(point, "20,30"),
      () => drag(point, "@2", { distance: 100 }),
      () => drag("@1", "up", { hold: -1 }),
      () => drag("@1", "@2", { pause: 0.5 }),
      () => key("delete"),
      () => key("ENTER", { duration: 100 }),
    ]) {
      try {
        await invoke()
      } catch (error) {
        failures.push({ code: error.code, ...error.data })
      }
    }
    return failures
  `;
  expect(run([script]).envelope.data).toEqual(
    Array(13).fill({ code: "INVALID_ARGS", delivery: "not_sent" }),
  );
});
