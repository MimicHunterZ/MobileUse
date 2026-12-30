import { execFileSync, fork, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  closeSync,
  constants,
  existsSync,
  mkdtempSync,
  openSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMobileUsePaths } from "@mimichunterz/mobileuse-daemon/client";
import {
  type CliHelloResult,
  DaemonMethod,
  type JsonValue,
  MAX_FRAME_BYTES,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { expect, it, onTestFinished, vi } from "vitest";
import { hello, listen, type Reply } from "../test/daemon.ts";
import { commandArgs, parseArgv } from "./argv.ts";
import type { ScriptRequest } from "./code-mode/runner.ts";
import { CommandSession } from "./execute.ts";
import { runCli } from "./index.ts";

it("writes the entire JSON response to a pipe and preserves the exit code", () => {
  const option = `--${"x".repeat(96 * 1024)}`;
  const result = spawnSync(process.execPath, [join(import.meta.dirname, "bin.ts"), option], {
    encoding: "utf8",
  });

  expect(result.status).toBe(2);
  expect(result.stderr).toBe("");
  expect(result.stdout.endsWith("\n")).toBe(true);
  expect(JSON.parse(result.stdout).error.message).toBe(`Unknown option: ${option}`);
});

it.skipIf(process.platform === "win32")("times out while waiting for eval file EOF", () => {
  const fifo = join(tmpdir(), randomUUID());
  execFileSync("mkfifo", [fifo]);
  const writer = openSync(fifo, constants.O_RDWR);
  try {
    const result = spawnSync(
      process.execPath,
      [join(import.meta.dirname, "bin.ts"), "eval", "--file", fifo, "--timeout", "100ms"],
      { encoding: "utf8", timeout: 5000 },
    );
    expect(result.status).toBe(7);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: "TIMEOUT",
      data: { execution: "not_started" },
    });
  } finally {
    closeSync(writer);
    unlinkSync(fifo);
  }
});

it("rejects a protocol 1 daemon before submitting Kotlin eval", async () => {
  const { paths, requests } = await listen(() => ({ ...hello, protocol: 1 }));
  const result = await runCli(["eval", "--runtime", "native", "42"], { paths, env: {} });
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: "PROTOCOL_MISMATCH",
    data: { execution: "not_started" },
  });
  expect(requests.map(({ method }) => method)).toEqual([DaemonMethod.CLI_HELLO]);
});

it("treats contradictory eval receipts as unknown after sending", async () => {
  const { paths } = await listen((_rpc, request) => {
    if (request.method === DaemonMethod.CLI_HELLO) return hello;
    throw new RpcProtocolError("EVAL_FAILED", "failed", { execution: "not_started" });
  });
  const result = await runCli(["eval", "app"], { paths, env: {} });
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: "PROTOCOL_MISMATCH",
    data: { execution: "unknown" },
  });
});

it("rejects ambiguous eval source and target arguments before sending", async () => {
  const { paths, requests } = await listen(() => null);
  for (const args of [
    [],
    ["@12"],
    ["   "],
    [`obj_${"a".repeat(32)}`],
    ["@12", "self", "extra"],
    ["not-a-handle", "app"],
    ["@9007199254740992", "app"],
    ["@2", "app", "--file", "other.kt"],
    ["--file", ""],
    ["--thread", "ui", "app"],
    ["app", "--thread", "worker", "--thread", "main"],
    ["--runtime", "jvm", "app"],
    ["app", "--runtime", "native", "--runtime", "flutter"],
    ["--library", "", "app"],
    ["--library", "   ", "app"],
    ["app", "--library", "a.dart", "--library", "b.dart"],
    ["app", "--build", "a"],
    ["app", "--force"],
  ]) {
    const result = await runCli(["eval", ...args], { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: "INVALID_ARGS",
      data: { execution: "not_started" },
    });
  }
  expect(requests).toHaveLength(0);
});

it("rejects invalid UTF-8 and blank eval files before connecting", async () => {
  const { paths, requests } = await listen(() => null);
  const file = join(tmpdir(), `mobileuse-cli-${randomUUID()}.dart`);
  onTestFinished(() => unlinkSync(file));
  for (const contents of [Buffer.from([0xff]), " \n\t"]) {
    writeFileSync(file, contents);
    const result = await runCli(["eval", "@12", "--file", file], { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: "INVALID_ARGS",
      data: { execution: "not_started" },
    });
  }
  expect(requests).toHaveLength(0);
});

it("forwards eval runtime, source file path, and omits unspecified thread", async () => {
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : { thread: "main", value: 3 },
  );
  const inline = await runCli(["eval", "1 + 2"], { paths, env: {} });
  expect(inline.exitCode).toBe(0);
  expect(requests[1]?.params).toEqual({
    code: "1 + 2",
    deadlineMs: expect.any(Number),
  });
  expect(JSON.parse(inline.stdout)).toMatchObject({
    ok: true,
    command: "eval",
    data: { thread: "main", value: 3 },
  });

  const dartFile = join(tmpdir(), `mobileuse-cli-${randomUUID().slice(0, 8)}.dart`);
  writeFileSync(dartFile, "1 + 2\n");
  onTestFinished(() => unlinkSync(dartFile));

  const fromFile = await runCli(
    ["eval", "--runtime", "flutter", "--library", "eval_repo.dart", "--file", dartFile],
    {
      paths,
      env: {},
    },
  );
  expect(fromFile.exitCode).toBe(0);
  expect(requests[3]?.params).toEqual({
    runtime: "flutter",
    library: "eval_repo.dart",
    file: dartFile,
    code: "1 + 2\n",
    deadlineMs: expect.any(Number),
  });
});

it("rejects proxy options without invoking traps or inheriting the default lock", async () => {
  const { paths, requests } = await listen(() => hello);
  const script = `
    const traps = []
    const options = new Proxy({}, {
      get(_, key) {
        traps.push(key)
        if (key === "then") return resolve => resolve({ lock: "other" })
      },
      has(_, key) { traps.push(key); return false }
    })
    const target = await options
    traps.length = 0
    const errors = []
    for (const call of [
      () => mobileuse.input.key("ENTER", options),
      () => mobileuse.input.swipe("up", options),
    ]) {
      try { await call() }
      catch (error) { errors.push({ code: error.code, ...error.data }) }
    }
    return { target, traps, errors }
  `;
  const result = await runCli(["run", script], { paths, env: { MOBILEUSE_LOCK: "default" } });
  expect(requests).toEqual([]);
  expect(JSON.parse(result.stdout).data).toEqual({
    target: { lock: "other" },
    traps: [],
    errors: Array(2).fill({ code: "INVALID_ARGS", delivery: "not_sent" }),
  });
});

it("honors non-enumerable script eval options and reads getters once", async () => {
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : { thread: "main", value: 1 },
  );
  const script = `
    let reads = 0
    await mobileuse.eval(Object.defineProperties({ code: "1" }, {
      lock: { get() { reads++; return "other" } },
      app: { value: "com.example.other" },
      timeout: { value: "30s" },
    }))
    await mobileuse.eval({ code: "1", lock: undefined, app: undefined })
    return reads
  `;
  const result = await runCli(["run", "--timeout", "5s", script], {
    paths,
    env: { MOBILEUSE_LOCK: "default", MOBILEUSE_APP: "com.example.default" },
  });
  expect(requests[1]?.params).toMatchObject({ lock: "other", app: "com.example.other" });
  expect(requests[1]?.timeoutMs).toBeGreaterThan(25000);
  expect(requests[2]?.params).toMatchObject({ lock: "default", app: "com.example.default" });
  expect(JSON.parse(result.stdout).data).toBe(1);
});

it("binds eval handles and passes code after -- verbatim", async () => {
  const handle = `obj_${"a".repeat(32)}`;
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : { target: handle, thread: "main", value: -3 },
  );
  const result = await runCli(["eval", handle, "--", "-1 - 2"], { paths, env: {} });
  expect(result.exitCode).toBe(0);
  expect(requests[1]?.params).toMatchObject({ target: handle, code: "-1 - 2" });
  expect(JSON.parse(result.stdout).data).toEqual({ target: handle, thread: "main", value: -3 });
});

it("validates allowed and disallowed --runtime and --thread eval flags", async () => {
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO
      ? hello
      : {
          thread: (req.params as { thread?: "main" | "worker" } | undefined)?.thread ?? "main",
          value: 1,
        },
  );

  for (const [args, expected] of [
    [["--runtime", "native", "--thread", "main", "1"], { runtime: "native", thread: "main" }],
    [["--runtime", "flutter", "--thread", "worker", "1"], { runtime: "flutter", thread: "worker" }],
  ] as const) {
    const result = await runCli(["eval", ...args], { paths, env: {} });
    expect(result.exitCode).toBe(0);
    expect(requests.at(-1)?.params).toMatchObject(expected);
  }

  const sentCount = requests.length;
  for (const [args, expectedMessage] of [
    [["--runtime", "dart", "1"], "Expected --runtime native|flutter"],
    [["--runtime", "FLUTTER", "1"], "Expected --runtime native|flutter"],
    [["--runtime", "", "1"], "Invalid eval option --runtime"],
    [["--thread", "background", "1"], "Expected --thread main|worker"],
    [["--thread", "MAIN", "1"], "Expected --thread main|worker"],
    [["--thread", "", "1"], "Invalid eval option --thread"],
  ] as const) {
    const result = await runCli(["eval", ...args], { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error).toMatchObject({
      code: "INVALID_ARGS",
      message: expectedMessage,
      data: { execution: "not_started" },
    });
  }
  expect(requests).toHaveLength(sentCount);
});

it.each(["tap", "longpress"])(
  "rejects invalid %s targets and options before submitting input",
  async (command) => {
    const { paths, requests } = await listen(() => null);
    for (const args of [
      [],
      ["@9007199254740992"],
      ["@1", "1,2"],
      ["@0"],
      ["-1,0"],
      ["0,-1"],
      ["NaN,1"],
      ["1,Infinity"],
      ["1,"],
      ["1,2,3"],
      ["1,2", "3,4"],
      ["1,2", "--id", "button"],
      ["1,2", "--find", "OK"],
      ["1,2", "--class", "Button"],
      ["1,2", "--exact"],
      ["1,2", "--full"],
      ["1,2", "--format", "yaml"],
      ["1,2", "--format=text", "--format=json"],
      ["1,2", "--app="],
      ["1,2", "--device", "a", "-d", "b"],
    ]) {
      const result = await runCli([command, ...args], { paths, env: {} });
      expect(result.exitCode).toBe(2);
      expect(JSON.parse(result.stdout)).toMatchObject({
        command,
        ok: false,
        error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
      });
    }
    expect(requests).toHaveLength(0);
  },
);

it("rejects invalid or inapplicable press durations before connecting", async () => {
  const { paths, requests } = await listen(() => null);
  for (const args of [
    ["tap", "@1", "--duration", "800"],
    ["longpress", "@1", "--duration"],
    ["longpress", "@1", "--interval", "100"],
    ["longpress", "@1", "--timeout", "5000"],
    ["doubletap", "@1", "--timeout", "5000"],
    ["longpress", "@1", "--duration=800", "--duration", "600"],
    ...[
      "",
      "0",
      "-10",
      "1.2",
      "+1",
      "1e3",
      "1s",
      "800ms",
      " 1",
      "Infinity",
      "NaN",
      "2147483648",
      "9007199254740993",
      "9".repeat(400),
    ].map((raw) => ["longpress", "1,2", "--duration", raw]),
  ]) {
    const result = await runCli(args, { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: args[0],
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
  expect(requests).toHaveLength(0);
});

it("rejects conflicting drag endpoints, invalid timing and misplaced options before connecting", async () => {
  const { paths, requests } = await listen(() => null);
  for (const args of [
    ["drag", "right"],
    ["drag", "@1", "@1"],
    ["drag", "1,2", "1.0,2"],
    ["drag", "@1", "@2", "--distance", "1"],
    ["drag", "@1", "up", "--distance", "0"],
    ["drag", "@1", "up", "--distance", "0.5", "--distance=2"],
    ["drag", "@1", "right", "--duration", "1s"],
    ["drag", "1,2", "3,4", "--distance=1"],
    ["drag", "@1", "@2", "--duration", "0"],
    ["drag", "@1", "@2", "--hold", "-1"],
    ["drag", "@1", "@2", "--pause", "2147483648"],
    ["drag", "@1", "@2", "--pause", "30ms"],
    ["drag", "@1", "@2", "--hold=1", "--hold=2"],
    ["swipe", "up", "--hold", "10"],
    ["tap", "@1", "--pause", "10"],
  ]) {
    const result = await runCli(args, { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
  expect(requests).toHaveLength(0);
});

it("rejects ambiguous swipe paths and invalid units before connecting", async () => {
  const { paths, requests } = await listen(() => null);
  for (const args of [
    [],
    ["up", "down"],
    ["@1"],
    ["1,2"],
    ["@1", "3,4"],
    ["1,2", "@1"],
    ["1,2", "1,2"],
    ["1,2", "3,4", "up"],
    ["1,2", "3,4", "--distance", "1"],
    ["up", "--duration", "300ms"],
    ["right", "--distance=3", "--distance=4"],
    ...["0", "-1", "1.2", "2px", "1e2", "NaN", "Infinity", "0.0", ""].map((v) => [
      "down",
      "--distance",
      v,
    ]),
  ]) {
    const result = await runCli(["swipe", ...args], { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: "swipe",
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
  expect(requests).toHaveLength(0);
});

it.each<{ args: string[]; params: object; receipt: Record<string, JsonValue> }>([
  {
    args: ["tap", "12,34"],
    params: { action: "tap", target: { x: 12, y: 34 } },
    receipt: {},
  },
  {
    args: ["longpress", "@42"],
    params: { action: "longpress", target: { ref: 42 }, durationMs: 1000 },
    receipt: { target: "@42" },
  },
  {
    args: ["longpress", "12,34", "--duration", "800", "--timeout", "5s"],
    params: { action: "longpress", target: { x: 12, y: 34 }, durationMs: 800 },
    receipt: {},
  },
  ...["swipe", "drag"].flatMap((action) => {
    const point = { x: 100, y: 50 };
    const params = {
      action,
      target: point,
      direction: "right",
      durationMs: 300,
      ...(action === "drag" && { holdMs: 0, pauseMs: 0 }),
    };
    return [
      { args: [action, "100,50", "right"], params, receipt: { point, end: { x: 199, y: 50 } } },
      {
        args: [action, "100,50", "right", "--distance", "0.5"],
        params: { ...params, distance: 0.5 },
        receipt: { point, end: { x: 250, y: 50 } },
      },
    ];
  }),
  {
    args: ["drag", "12,34", "80,40"],
    params: {
      action: "drag",
      target: { x: 12, y: 34 },
      end: { x: 80, y: 40 },
      holdMs: 0,
      durationMs: 300,
      pauseMs: 0,
    },
    receipt: { end: { x: 80, y: 40 } },
  },
  {
    args: ["swipe", "@12", "right", "--distance", "25"],
    params: {
      action: "swipe",
      target: { ref: 12 },
      direction: "right",
      distance: 25,
      durationMs: 300,
    },
    receipt: { target: "@12", end: { x: 37, y: 34 } },
  },
  {
    args: ["drag", "@12", "@25"],
    params: {
      action: "drag",
      target: { ref: 12 },
      end: { ref: 25 },
      holdMs: 0,
      durationMs: 300,
      pauseMs: 0,
    },
    receipt: { target: "@12", endTarget: "@25", end: { x: 80, y: 40 } },
  },
  {
    args: ["drag", "12,34", "@25", "--hold", "800", "--duration", "400", "--pause", "300"],
    params: {
      action: "drag",
      target: { x: 12, y: 34 },
      end: { ref: 25 },
      holdMs: 800,
      durationMs: 400,
      pauseMs: 300,
    },
    receipt: { endTarget: "@25", end: { x: 80, y: 40 } },
  },
  {
    args: ["drag", "@12", "down", "--distance", "0.2"],
    params: {
      action: "drag",
      target: { ref: 12 },
      direction: "down",
      distance: 0.2,
      holdMs: 0,
      durationMs: 300,
      pauseMs: 0,
    },
    receipt: { target: "@12", end: { x: 12, y: 54 } },
  },
  {
    args: ["swipe", "up", "--distance", "0.35"],
    params: { action: "swipe", target: "center", direction: "up", durationMs: 300, distance: 0.35 },
    receipt: { end: { x: 12, y: 4 } },
  },
  {
    args: ["swipe", "12,34", "12,4", "--duration", "400"],
    params: { action: "swipe", target: { x: 12, y: 34 }, end: { x: 12, y: 4 }, durationMs: 400 },
    receipt: { end: { x: 12, y: 4 } },
  },
])("dispatches $args and preserves its receipt", async ({ args, params, receipt }) => {
  const data = {
    deviceId: "dev",
    via: "adb",
    delivery: "sent",
    point: { x: 12, y: 34 },
    ui: { kind: "full", snapshotId: "snap_01", snapshotPath: "tree.json", text: "tree:" },
    ...receipt,
  };
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : data,
  );

  const result = await runCli([...args, "--app", "demo", "--format", "json"], {
    paths,
    env: { MOBILEUSE_DEVICE: "dev", MOBILEUSE_LOCK: "lock_demo" },
  });
  expect(requests.map((req) => req.method)).toEqual([DaemonMethod.CLI_HELLO, DaemonMethod.INPUT]);
  expect(requests[1]?.params).toEqual({
    ...params,
    format: "json",
    device: "dev",
    lock: "lock_demo",
    app: "demo",
    deadlineMs: expect.any(Number),
  });
  expect(requests[1]?.timeoutMs).toBeGreaterThan(0);
  expect(result.exitCode).toBe(0);
  expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, command: args[0], data });
});

it.each<[string[], JsonValue]>([
  [["devices"], {}],
  [["lock"], {}],
  [["find", "a"], { snapshotPath: "tree.json", matches: [{}] }],
  [["tree", "--format", "json"], { tree: [] }],
  [["tree"], { text: "no snapshot" }],
  [["unlock", "--lock", "a"], { released: true, lockId: "b", deviceId: "dev" }],
  [["key", "HOME", "--device", "a"], { key: "HOME", deviceId: "b", delivery: "sent", via: "adb" }],
])("rejects a malformed or unrelated reply for %j", async (args, reply) => {
  const { paths } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : reply,
  );
  const result = await runCli(args, { paths, env: {} });
  expect(result.exitCode).toBe(6);
  expect(JSON.parse(result.stdout).error).toMatchObject({
    code: "PROTOCOL_MISMATCH",
    ...(args[0] === "key" && { data: { delivery: "unknown", release: "unknown" } }),
  });
});

const unknown = { delivery: "unknown", release: "unknown" };
const notSent = { delivery: "not_sent" };

it("rejects new script commands while flushing logs after the result", async () => {
  const { paths, requests } = await listen(() => hello);
  const worker = fork(join(import.meta.dirname, "code-mode/worker.ts"), { silent: true });
  onTestFinished(() => {
    if (worker.exitCode === null) worker.kill();
  });
  const messages: unknown[] = [];
  worker.on("message", (message) => {
    messages.push(message);
    if (messages.length === 1) worker.send("after-result");
    if (Array.isArray(message)) worker.stderr?.resume();
  });
  const closed = once(worker, "close");
  const args = commandArgs(parseArgv(["run"]), {});
  if (args.path !== "run") throw new Error("Expected run");
  worker.send({
    source: "<inline>",
    pretty: false,
    defaults: args.values,
    connection: { paths },
    code: `
      // Keep the worker alive in flush() until the parent receives our probe.
      process.stderr.write("x".repeat(2 * 1024 * 1024))
      process.once("message", async () => {
        const results = await Promise.allSettled([
          mobileuse.lock(), mobileuse.input.key("ENTER"), mobileuse.eval({code: "1"})
        ])
        process.send(results.map(r => r.reason))
      })
      return 7
    `,
  } satisfies ScriptRequest);
  expect(await closed).toEqual([0, null]);
  expect(requests).toEqual([]);
  expect(messages).toMatchObject([
    { type: "mobileuse.run", payload: { ok: true } },
    [
      { code: "DISCONNECTED" },
      { code: "DISCONNECTED", data: notSent },
      { code: "DISCONNECTED", data: { execution: "not_started" } },
    ],
  ]);
});

it("cannot start a connection when a session closes during eval preparation", async () => {
  const { paths, requests } = await listen(() => null);
  const args = commandArgs(parseArgv(["eval", "1"]), {});
  if (args.path !== "eval") throw new Error("Expected eval");
  const session = new CommandSession({ paths });
  const pending = session.execute(args, Date.now());
  session.close();
  await expect(pending).rejects.toMatchObject({
    code: "DISCONNECTED",
    data: { execution: "not_started" },
  });
  expect(requests).toEqual([]);
});

it("does not start a daemon if the session closes during the first socket attempt", async () => {
  const home = mkdtempSync(join(tmpdir(), "mobileuse-close-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  const paths = resolveMobileUsePaths(home);
  const marker = join(home, "spawned");
  const daemonBinPath = join(home, "fake-daemon.mjs");
  writeFileSync(
    daemonBinPath,
    `
      import { writeFileSync } from "node:fs"
      import { createServer } from "node:net"
      writeFileSync(${JSON.stringify(marker)}, "1")
      const server = createServer(socket => { socket.destroy(); server.close() })
      server.listen(${JSON.stringify(paths.socketPath)})
      setTimeout(() => process.exit(1), 3000).unref()
    `,
  );
  const session = new CommandSession({ paths, daemonBinPath });
  const args = commandArgs(parseArgv(["key", "ENTER"]), {});
  if (args.path !== "key") throw new Error("Expected key");
  const pending = session.execute(args, Date.now());
  session.close();
  await expect(pending).rejects.toMatchObject({ code: "DISCONNECTED", data: notSent });
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(paths.startLockPath)).toBe(false);
});

it("does not send hello if the session closes while connecting to an existing daemon", async () => {
  const { paths, requests } = await listen(() => hello);
  const session = new CommandSession({ paths });
  const args = commandArgs(parseArgv(["devices"]), {});
  if (args.path !== "devices") throw new Error("Expected devices");
  const pending = session.execute(args, Date.now());
  session.close();
  await expect(pending).rejects.toMatchObject({ code: "DISCONNECTED" });
  expect(requests).toEqual([]);
});

it("closes a handshake in flight without writing the input request", async () => {
  const { paths, requests } = await listen(() => {
    session.close();
    return hello;
  });
  const session = new CommandSession({ paths });
  const args = commandArgs(parseArgv(["key", "ENTER"]), {});
  if (args.path !== "key") throw new Error("Expected key");
  await expect(session.execute(args, Date.now())).rejects.toMatchObject({
    code: "DISCONNECTED",
    data: notSent,
  });
  expect(requests.map((request) => request.method)).toEqual([DaemonMethod.CLI_HELLO]);
});

it.each(["handshake", "disconnect"])(
  "isolates script call stacks on shared %s failure",
  async (failure) => {
    let calls = 0;
    const { paths, requests } = await listen(async (rpc, request) => {
      if (failure === "handshake")
        throw new RpcProtocolError("PROTOCOL_MISMATCH", "Wrong protocol", { expectedProtocol: 2 });
      if (request.method === DaemonMethod.CLI_HELLO) return hello;
      if (++calls === 2) rpc.close();
      else await once(rpc.closedSignal, "abort");
      return null;
    });
    const code = `
      function first() { return mobileuse.devices() }
      function second() { return mobileuse.locks() }
      const [a, b] = (await Promise.allSettled([first(), second()])).map(r => r.reason)
      return {
        same: a === b,
        errors: [a, b].map(e => ({
          code: e.code, message: e.message, data: e.data, stack: e.stack, cause: e.cause?.code
        }))
      }
    `;
    const result = await runCli(["run", code], { paths, env: {} });
    const handshake = failure === "handshake";
    expect(requests).toHaveLength(handshake ? 1 : 3);
    const error = handshake
      ? { code: "PROTOCOL_MISMATCH", message: "Wrong protocol", data: { expectedProtocol: 2 } }
      : { code: "DISCONNECTED", message: "RPC connection closed" };
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: true,
      data: {
        same: false,
        errors: ["first", "second"].map((name) => ({
          ...error,
          stack: expect.stringContaining(`at ${name} (`),
          cause: error.code,
        })),
      },
    });
  },
);

it("isolates nested error data across concurrent and later calls after a failed handshake", async () => {
  let details: JsonValue = { version: 3 };
  for (let i = 0; i < 2500; i++) details = [details];
  const { paths, requests } = await listen(() => {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Wrong protocol", {
      expectedProtocol: 2,
      details,
    });
  });
  const code = `
    function leaf({ details }) {
      while (Array.isArray(details)) details = details[0]
      return details
    }
    const [a, b] = (await Promise.allSettled([mobileuse.devices(), mobileuse.locks()])).map(r => r.reason)
    a.data.expectedProtocol = 99
    leaf(a.data).version = 88
    const c = await mobileuse.devices().catch(e => e)
    return [b, c, a.cause].map(e => [e.name, e.data.expectedProtocol, leaf(e.data).version])
  `;
  const result = await runCli(["run", code], { paths, env: {} });
  expect(requests.map((request) => request.method)).toEqual([DaemonMethod.CLI_HELLO]);
  const original = ["RpcRemoteError", 2, 3];
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: true,
    data: [original, original, original],
  });
});

it("reports no input sent when the handshake fails", async () => {
  const { paths, requests } = await listen(() => {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Wrong protocol", { expectedProtocol: 2 });
  });
  const result = await runCli(["tap", "@1"], { paths, env: {} });
  expect(requests.map((req) => req.method)).toEqual([DaemonMethod.CLI_HELLO]);
  expect(result.exitCode).toBe(6);
  expect(JSON.parse(result.stdout).error.data).toEqual(notSent);
});

it("reports no input sent when encoding fails on a connected socket", async () => {
  const { paths, requests } = await listen(() => hello);
  const result = await runCli(["key", "HOME"], {
    paths,
    env: { MOBILEUSE_LOCK: "x".repeat(MAX_FRAME_BYTES) },
  });
  expect(requests.map((req) => req.method)).toEqual([DaemonMethod.CLI_HELLO]);
  expect(result.exitCode).toBe(1);
  expect(JSON.parse(result.stdout).error.data).toEqual(notSent);
});

it.each<[string, Reply, string, number, object]>([
  [
    "disconnect",
    (rpc) => {
      rpc.close();
      return null;
    },
    "DISCONNECTED",
    8,
    unknown,
  ],
  [
    "timeout",
    async (rpc) => {
      await once(rpc.closedSignal, "abort");
      return null;
    },
    "TIMEOUT",
    7,
    unknown,
  ],
  [
    "missing receipt",
    () => {
      throw new RpcProtocolError("DISCONNECTED", "RPC connection closed");
    },
    "PROTOCOL_MISMATCH",
    6,
    unknown,
  ],
  [
    "invalid receipt",
    () => {
      throw new RpcProtocolError("TIMEOUT", "Interrupted", {
        delivery: "not_sent",
        release: "confirmed",
      });
    },
    "PROTOCOL_MISMATCH",
    6,
    unknown,
  ],
  [
    "wrong gesture",
    () => ({ deviceId: "dev", via: "adb", delivery: "sent", point: { x: 12, y: 34 } }),
    "PROTOCOL_MISMATCH",
    6,
    unknown,
  ],
  [
    "lock",
    () => {
      throw new RpcProtocolError("LOCK_REQUIRED", "Missing lock", {
        delivery: "not_sent",
        deviceId: "dev",
      });
    },
    "LOCK_REQUIRED",
    4,
    { ...notSent, deviceId: "dev" },
  ],
  [
    "released",
    () => {
      throw new RpcProtocolError("TIMEOUT", "Interrupted", {
        delivery: "unknown",
        release: "confirmed",
      });
    },
    "TIMEOUT",
    7,
    { ...unknown, release: "confirmed" },
  ],
])("reports %s after writing input exactly once", async (_, reply, code, exit, data) => {
  const { paths, requests } = await listen((rpc, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : reply(rpc, req),
  );
  const result = await runCli(["swipe", "up", "--timeout", "1s"], { paths, env: {} });
  expect(requests.map((req) => req.method)).toEqual([DaemonMethod.CLI_HELLO, DaemonMethod.INPUT]);
  expect(result.exitCode).toBe(exit);
  const body = JSON.parse(result.stdout);
  expect(body).toMatchObject({ ok: false, command: "swipe", error: { code } });
  expect(body.error.data).toEqual(data);
});

it.each<[string[], number, number, JsonValue]>([
  [["devices"], 2147483647, 2147483647, { devices: [] }],
  [
    ["tap", "12,34"],
    2147483647,
    2147483647,
    { deviceId: "dev", via: "adb", delivery: "sent", point: { x: 12, y: 34 } },
  ],
  [["eval", "1"], 2147483647, 2147483647, { thread: "main", value: 1 }],
  [["eval", "1"], 1000, 1200, { thread: "main", value: 1 }],
])("bounds the RPC wait for %j with --timeout %ims", async (args, timeout, expected, reply) => {
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : reply,
  );
  const startedAt = Date.now();
  const clock = vi.spyOn(Date, "now").mockReturnValue(startedAt);
  onTestFinished(() => clock.mockRestore());
  const result = await runCli([...args, "--timeout", `${timeout}ms`], { paths, env: {} });
  expect(result.exitCode).toBe(0);
  expect(requests[1]?.timeoutMs).toBe(expected);
  if (args[0] !== "devices") {
    expect(requests[1]?.params).toMatchObject({ deadlineMs: startedAt + timeout });
  }
});

it("rejects empty --timeout and empty tree target instead of falling back to defaults", async () => {
  const { paths, requests } = await listen(() => hello);

  const timeoutResult = await runCli(["devices", "--timeout="], { paths, env: {} });
  expect(timeoutResult.exitCode).toBe(2);
  expect(JSON.parse(timeoutResult.stdout)).toMatchObject({
    ok: false,
    command: "devices",
    error: { code: "INVALID_ARGS" },
  });

  const treeResult = await runCli(["tree", ""], { paths, env: {} });
  expect(treeResult.exitCode).toBe(2);
  expect(JSON.parse(treeResult.stdout)).toMatchObject({
    ok: false,
    command: "tree",
    error: { code: "INVALID_ARGS" },
  });

  expect(requests).toHaveLength(0);
});

it("rejects unknown commands and invalid args before connecting or auto-starting mobileuse-daemon", async () => {
  const tmpHome = mkdtempSync(join(tmpdir(), "mobileuse-no-autostart-"));
  onTestFinished(() => rmSync(tmpHome, { recursive: true, force: true }));
  const paths = resolveMobileUsePaths(tmpHome);
  const marker = join(tmpHome, "daemon-spawned");
  const fakeDaemon = join(tmpHome, "fake-daemon.mjs");
  writeFileSync(
    fakeDaemon,
    `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "1");\n`,
  );

  for (const [args, command] of [
    [["unknown-command"], "unknown-command"],
    [["", "extra"], ""],
    [["daemon"], "daemon"],
    [["daemon", "status", "extra"], "daemon status"],
    [["locate"], "locate"],
    [["devices", "--timeout="], "devices"],
    [["devices", "--timeout", "2147483648ms"], "devices"],
    [["tap", "12,34", "--timeout", "597h"], "tap"],
    [["eval", "1", "--timeout", "2147483648ms"], "eval"],
    [["tree", ""], "tree"],
  ] as const) {
    const result = await runCli(args, { paths, daemonBinPath: fakeDaemon, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      command,
      error: { code: "INVALID_ARGS" },
    });
  }
  expect(existsSync(marker)).toBe(false);
  expect(existsSync(paths.startLockPath)).toBe(false);

  let connections = 0;
  const server = createServer((socket) => {
    connections++;
    socket.destroy();
  });
  server.listen(paths.socketPath);
  await once(server, "listening");
  onTestFinished(() => new Promise<void>((resolve) => server.close(() => resolve())));

  for (const args of [
    ["unknown-command"],
    ["locate"],
    ["locate", "@0"],
    ["locate", "@1", "@2"],
    ["locate", "@1", "--id", "login"],
    ["locate", "@1", "--full"],
    ["find", ""],
    ["find", "--exact"],
    ["tree", "--depth", "2", "--depth", "5"],
    ["tree", "-d", "A", "--device", "B"],
    ["tree", "--full", "--full"],
    ["tree", "--id", "login"],
    ["tree", "@1", "@2"],
    ["tree", "@0"],
    ["tree", "--format", "xml"],
    ["tree", "--depth", "0"],
    ["tree", "--depth", "1.5"],
    ["tree", "--depth", "9".repeat(310)],
  ]) {
    const result = await runCli(args, { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout).error.code).toBe("INVALID_ARGS");
  }
  expect(connections).toBe(0);
});

it("preserves eval and input error receipts when parseArgv fails", async () => {
  const evalResult = await runCli(["--pretty", "eval", "--unknown"], { env: {} });
  expect(evalResult.exitCode).toBe(2);
  expect(evalResult.stdout).toContain("\n  ");
  expect(JSON.parse(evalResult.stdout)).toMatchObject({
    ok: false,
    command: "eval",
    error: { code: "INVALID_ARGS", data: { execution: "not_started" } },
  });

  const tapResult = await runCli(["tap", "--unknown"], { env: {} });
  expect(tapResult.exitCode).toBe(2);
  expect(JSON.parse(tapResult.stdout)).toMatchObject({
    ok: false,
    command: "tap",
    error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
  });
});

it("validates option ownership, repetition and extra arguments before help or version", async () => {
  for (const [args, receipt] of [
    [["eval", "-d", "A", "-d", "B", "--help"], { execution: "not_started" }],
    [["eval", "--file", "a.kt", "--file=b.kt", "--help"], { execution: "not_started" }],
    [["eval", "--file", "--help"], { execution: "not_started" }],
    [["eval", "--format", "json", "--help"], { execution: "not_started" }],
    [["eval", "@12", "app", "extra", "--help"], { execution: "not_started" }],
    [["tap", "-d", "A", "--device=B", "--help"], { delivery: "not_sent" }],
    [["locate", "@1", "@2", "--help"], undefined],
    [["tree", "--id", "login", "--help"], undefined],
    [["find", "--exact", "--exact", "--version"], undefined],
    [["find", "one", "two", "--help"], undefined],
    [["find", "--help", "--class"], undefined],
    [["find", "--help", "--full"], undefined],
    [["find", "--id", "a", "--id=b", "--help"], undefined],
  ] as const) {
    const result = await runCli(args, { env: {} });
    expect(result.exitCode, args.join(" ")).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      ok: false,
      error: { code: "INVALID_ARGS", ...(receipt && { data: receipt }) },
    });
  }

  const globalHelp = JSON.parse((await runCli(["--help"], { env: {} })).stdout);
  for (const args of [
    [],
    ["daemon", "--help"],
    ["key", "-h"],
    ["locate", "--help"],
    ["tree", "--depth", "bad", "--help"],
    ["eval", "--file", "missing.kt", "--help"],
    ["eval", "--runtime", "invalid", "--thread", "bad", "--help"],
    ["eval", "@12", "app", "--file", "missing.kt", "--help"],
    ["find", "--exact", "--help"],
  ]) {
    const result = await runCli(args, { env: {} });
    expect(result.exitCode).toBe(0);
    const { command, data } = JSON.parse(result.stdout);
    expect(command).toBe("help");
    expect(data.commands).toEqual(globalHelp.data.commands);
    expect(data.commands).toContain("find [text] [--class C] [--id ID] [--exact]");
  }
  const version = await runCli(["--help", "-v"], { env: {} });
  expect(JSON.parse(version.stdout)).toMatchObject({ ok: true, command: "version" });
});

it("does not consume short aliases with equals as values before help or execution", async () => {
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO
      ? hello
      : { lockId: "lock", deviceId: "C", note: "-d=A", since: "", expiresIn: "5m" },
  );
  const options = { paths, env: { MOBILEUSE_DEVICE: "B" } };
  for (const args of [
    ["unlock", "--force", "--lock", "-d=A"],
    ["find", "--id", "-d=A", "--device", "B", "--help"],
    ["eval", "--file", "-a=app", "--version"],
    ["tap", "@2", "-d=A", "--device", "B", "--help"],
  ]) {
    const result = await runCli(args, options);
    expect(result.exitCode, args.join(" ")).toBe(2);
    expect(JSON.parse(result.stdout).error.code).toBe("INVALID_ARGS");
  }
  expect(requests).toHaveLength(0);
  expect((await runCli(["lock", "--note=-d=A", "-d=C"], options)).exitCode).toBe(0);
  expect(requests.at(-1)?.params).toEqual({ note: "-d=A", device: "C" });
});

it("reports the unknown daemon subcommand and lists the available alternatives", async () => {
  const result = await runCli(["daemon", "restart"], { env: {} });
  expect(result.exitCode).toBe(2);
  expect(JSON.parse(result.stdout)).toMatchObject({
    ok: false,
    command: "daemon restart",
    error: {
      code: "INVALID_ARGS",
      message: 'Unknown daemon subcommand "restart": expected status or stop',
    },
  });
});

it("requires separate command words before dispatching a daemon request", async () => {
  const { paths, requests } = await listen((_, req) =>
    req.method === DaemonMethod.CLI_HELLO ? hello : { stopping: true },
  );
  for (const args of [["daemon stop"], ["daemon status"], ["daemon", "stop", "extra"]]) {
    const result = await runCli(args, { paths, env: {} });
    expect(result.exitCode, args.join(" ")).toBe(2);
    expect(JSON.parse(result.stdout).error.code).toBe("INVALID_ARGS");
  }
  expect(requests).toHaveLength(0);
  expect((await runCli(["daemon", "stop"], { paths, env: {} })).exitCode).toBe(0);
  expect(requests.at(-1)?.method).toBe(DaemonMethod.DAEMON_STOP);
});

it("distinguishes the four device keys from the Debug SDK editor action", async () => {
  const help = await runCli(["key", "--help"], { env: {} });
  expect(help.exitCode).toBe(0);
  const commands: string[] = JSON.parse(help.stdout).data.commands;
  expect(commands.filter((line) => line.startsWith("key "))).toEqual([
    "key <HOME|BACK|ENTER|DELETE> (BACK Android only, DELETE is backspace) [--format text|json]",
    "key action (Debug SDK) [--format text|json]",
  ]);
  for (const args of [
    [],
    ["DEL"],
    ["home"],
    ["ACTION"],
    ["action", "@1"],
    ["ENTER", "@1"],
    ["HOME", "1,2"],
    ["BACK", "HOME"],
    ["DELETE", "--duration", "1"],
    ["DELETE", "--interval", "1"],
    ["ENTER", "--app", "demo", "-a", "other"],
    ["HOME", "--id", "a"],
  ]) {
    const result = await runCli(["key", ...args], { env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: "key",
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
});

it("requires a single text argument and accepts an empty string only for fill", async () => {
  const { paths, requests } = await listen(() => null);
  for (const args of [
    ["type"],
    ["type", ""],
    ["type", "@12", "文字"],
    ["fill"],
    ["fill", "--"],
    ["fill", "@12", "文字"],
    ["fill", "文字", "--duration", "10"],
  ]) {
    const result = await runCli(args, { paths, env: {} });
    expect(result.exitCode).toBe(2);
    expect(JSON.parse(result.stdout)).toMatchObject({
      command: args[0],
      error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
    });
  }
  expect(requests).toEqual([]);
});

it.each([
  ["type", "x"],
  ["fill", ""],
  ["key", "action"],
])("retains the %s not-sent receipt when a preceding option is invalid", async (command, value) => {
  const result = await runCli(["--unknown", command, value], { env: {} });
  expect(JSON.parse(result.stdout)).toMatchObject({
    command,
    error: { code: "INVALID_ARGS", data: { delivery: "not_sent" } },
  });
});

it.each([
  ["type", " 中 A'\n👨‍👧 \" "],
  ["type", "--version"],
  ["fill", "--help"],
  ["fill", ""],
  ["fill", " "],
  ["fill", "@12"],
  ["key", "action"],
])("forwards %s %j literally and shows the SDK observation", async (action, value) => {
  const ui = { kind: "full", snapshotId: "s1", snapshotPath: "tree.json", text: "tree:" };
  const receipt = { deviceId: "dev", delivery: "sent", via: "sdk", ui };
  const { paths, requests } = await listen((_, { method }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    return action === "key" ? { ...receipt, key: value } : { ...receipt, action };
  });
  const result = await runCli([action, ...(value.startsWith("-") ? ["--"] : []), value], {
    paths,
    env: { MOBILEUSE_LOCK: "lock" },
  });
  expect(result.exitCode, result.stdout).toBe(0);
  expect(result.stdout).toBe(`${action === "key" ? "key action" : action} sent\ntree:`);
  expect(requests.map((request) => request.method)).toEqual([
    DaemonMethod.CLI_HELLO,
    DaemonMethod.INPUT,
  ]);
  expect(requests[1]?.params).toEqual({
    action,
    ...(action === "key" ? { key: value } : { text: value }),
    format: "text",
    lock: "lock",
    deadlineMs: expect.any(Number),
  });
});

it.each([
  ["type", "x"],
  ["fill", ""],
  ["key", "action"],
])("reports unknown delivery without release after %s disconnects", async (command, value) => {
  const { paths, requests } = await listen((rpc, { method }) => {
    if (method === DaemonMethod.CLI_HELLO) return hello;
    rpc.close();
    return null;
  });
  const result = await runCli([command, value], { paths, env: {} });
  expect(requests).toHaveLength(2);
  expect(result.exitCode).toBe(8);
  expect(JSON.parse(result.stdout).error.data).toEqual({ delivery: "unknown" });
});

it("rejects replies that belong to a different request on the daemon socket", async () => {
  const snapshot = { snapshotId: "snap_01", snapshotPath: "tree.json" };
  const sent = { deviceId: "dev", via: "adb", delivery: "sent" };
  const point = { x: 1, y: 2 };
  let reply: JsonValue = null;
  let handshake: CliHelloResult = hello;
  const { paths } = await listen((_, { method }) =>
    method === DaemonMethod.CLI_HELLO ? handshake : reply,
  );
  const cases: [string[], JsonValue][] = [
    [["tree"], { ...snapshot, yaml: "tree: []" }],
    [["tree", "--format", "json"], { ...snapshot, yaml: "tree: []" }],
    [["tree", "--format", "yaml"], { ...snapshot, text: "tree" }],
    [["eval", "@2", "self"], { target: "@3", thread: "main", value: null }],
    [["eval", "--thread", "worker", "1"], { thread: "main", value: 1 }],
    [["eval", "1"], { thread: "worker" }],
    [["key", "ENTER"], { ...sent, key: "HOME" }],
    [["tap", "@2"], { ...sent, point, target: "@3" }],
    [["drag", "1,2", "@3"], { ...sent, point, end: { x: 3, y: 4 }, endTarget: "@4" }],
    [["drag", "@2", "@3"], { ...sent, point, end: { x: 3, y: 4 }, target: "@2" }],
    [["drag", "1,2", "down"], { ...sent, point }],
    [["swipe", "down"], { ...sent, point }],
    [["longpress", "1,2"], { ...sent, point, end: { x: 1, y: 4 } }],
  ];
  for (const [args, result] of cases) {
    reply = result;
    const response = await runCli(args, { paths, env: {} });
    expect(response.exitCode, args.join(" ")).toBe(6);
    expect(JSON.parse(response.stdout)).toMatchObject({
      ok: false,
      error: { code: "PROTOCOL_MISMATCH" },
    });
  }
  handshake = { ...hello, protocol: hello.protocol + 1 };
  reply = { apps: [] };
  const response = await runCli(["apps"], { paths, env: {} });
  expect(response.exitCode).toBe(6);
});
