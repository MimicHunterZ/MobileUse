import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import {
  type JsonValue,
  PROTOCOL_VERSION,
  SdkMethod,
  SdkModule,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection } from "@mimichunterz/mobileuse-rpc";
import { describe, expect, it, onTestFinished } from "vitest";
import type { DeviceDiscoveryBackend } from "../discovery/adb-backend.ts";
import { LockManager } from "../lock-manager.ts";
import { AppLink } from "../session/app-link.ts";
import { Registry } from "../session/registry.ts";
import { executeEval } from "./execute.ts";
import { wrapSwiftSnippet } from "./ios.ts";

describe("wrapSwiftSnippet", () => {
  it("hoists attributed top-level imports and elides redundant Foundation/UIKit imports", () => {
    const code = `/* Outer /* nested */ comment */
// Leading line comment
@testable import HostModule
import /* redundant */ Foundation; import CoreGraphics
@preconcurrency import Combine
let value = 21 * 2
return value`;
    const wrapped = wrapSwiftSnippet(code, {
      session: 7,
      bridgeModule: "MobileUseCore",
      address: "0x600001234560",
    });
    expect(wrapped).toContain(
      "import UIKit\nimport MobileUseCore\n@testable import HostModule\nimport CoreGraphics\n@preconcurrency import Combine\n({ () -> String in",
    );
    expect(wrapped).not.toContain("import /* redundant */ Foundation");
    expect(wrapped).toContain(
      "let `self`: AnyObject? = MobileUseEvalBridge.object(at: 0x600001234560)",
    );
    expect(wrapped).toContain("return MobileUseEvalBridge.evaluate(session: 7) {");
    expect(wrapped).toContain("let value = 21 * 2\nreturn value");
  });

  it("keeps non-import leading attributes inside the snippet body", () => {
    const wrapped = wrapSwiftSnippet("@MainActor func helper() -> Int { 1 }\nreturn helper()", {
      session: 2,
      bridgeModule: "mobileuse_flutter",
    });
    expect(wrapped).toContain("let `self`: AnyObject? = nil");
    expect(wrapped).toContain(
      "return MobileUseEvalBridge.evaluate(session: 2) {\n@MainActor func helper()",
    );
  });

  it("rejects empty or comment-only snippets and unterminated block comments", () => {
    expect(() =>
      wrapSwiftSnippet("/* only comment */\nimport Foundation\n// trailing", {
        session: 1,
        bridgeModule: "MobileUse",
      }),
    ).toThrow(/Expected a Swift snippet/);

    expect(() =>
      wrapSwiftSnippet("/* outer /* nested */ missing close", {
        session: 1,
        bridgeModule: "MobileUse",
      }),
    ).toThrow(/Unterminated Swift comment/);
  });
});

function createDapAdapterScript(dir: string) {
  const scriptPath = join(dir, "fake-lldb-dap.mjs");
  const logPath = join(dir, "dap-events.jsonl");
  const source = `#!/usr/bin/env node
import { appendFileSync } from "node:fs";

const mode = process.env.TEST_DAP_MODE ?? "ok";
const logPath = ${JSON.stringify(logPath)};
let buf = Buffer.alloc(0);
let seq = 1;
const memoryPayload = Buffer.from(
  mode === "err"
    ? "CustomError(reason: \\"校验失败\\")"
    : JSON.stringify({ value: { greeting: "你好", worker: mode === "worker" } }),
  "utf8",
);

function record(entry) {
  appendFileSync(logPath, JSON.stringify(entry) + "\\n");
}

function send(msg) {
  const raw = JSON.stringify({ seq: seq++, ...msg });
  const packet = Buffer.from(\`Content-Length: \${Buffer.byteLength(raw, "utf8")}\\r\\n\\r\\n\${raw}\`, "utf8");
  // Split across two writes to verify byte-framed Content-Length reassembly.
  const mid = Math.max(1, Math.floor(packet.length / 2));
  process.stdout.write(packet.subarray(0, mid));
  process.stdout.write(packet.subarray(mid));
}

process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const end = buf.indexOf("\\r\\n\\r\\n");
    if (end < 0) return;
    const m = /Content-Length:\\s*(\\d+)/i.exec(buf.subarray(0, end).toString("ascii"));
    const len = Number(m[1]);
    if (buf.length < end + 4 + len) return;
    const req = JSON.parse(buf.subarray(end + 4, end + 4 + len).toString("utf8"));
    buf = buf.subarray(end + 4 + len);
    handle(req);
  }
});

async function handle(req) {
  record({ command: req.command, arguments: req.arguments });
  switch (req.command) {
    case "initialize":
      send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
      return;
    case "attach":
      if (mode === "busy") {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: false,
          message: "attach failed: tried to attach to process already being debugged",
        });
        return;
      }
      send({ type: "event", event: "initialized", body: {} });
      send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
      return;
    case "configurationDone":
      send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
      send({ type: "event", event: "stopped", body: { reason: "entry", threadId: 1 } });
      return;
    case "threads":
      send({
        type: "response",
        request_seq: req.seq,
        command: req.command,
        success: true,
        body: {
          threads: [
            { id: 1, name: "main" },
            { id: 9, name: "io.github.mimichunterz.mobileuse.eval-worker" },
          ],
        },
      });
      return;
    case "stackTrace":
      send({
        type: "response",
        request_seq: req.seq,
        command: req.command,
        success: true,
        body: {
          stackFrames:
            req.arguments.threadId === 9
              ? [
                  { id: 90, name: "mach_msg2_trap" },
                  {
                    id: 91,
                    name: "MobileUseEvalBridge.evalWorkerEntryPoint",
                    source: { path: "/repo/sdk/ios/Sources/MobileUseCore/MobileUseEvalBridge.swift" },
                  },
                ]
              : [
                  { id: 10, name: "mach_msg2_trap" },
                  {
                    id: 11,
                    name: "KeyboardObserver.update",
                    source: { path: "/repo/sdk/ios/Sources/MobileUse/MobileUse.swift" },
                  },
                  {
                    id: 12,
                    name: "static Demo.$main()",
                    source: { path: "/app/Sources/Host/Demo.swift" },
                  },
                ],
        },
      });
      return;
    case "evaluate":
      if (mode === "compile_error") {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: false,
          message: "error: <EXPR>:8:5: cannot find 'unknownSymbol' in scope",
        });
        return;
      }
      if (mode === "trap") {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: false,
          message: "Expression execution was interrupted: EXC_BREAKPOINT (code=1, subcode=0x104).",
        });
        return;
      }
      if (mode === "slow") {
        await new Promise((r) => setTimeout(r, 250));
      }
      send({
        type: "response",
        request_seq: req.seq,
        command: req.command,
        success: true,
        body: {
          result: \`(String) $R0 = "\${mode === "err" ? "ERR" : "OK"}:4398046511104:\${memoryPayload.length}"\`,
        },
      });
      return;
    case "readMemory": {
      const offset = Number(req.arguments.offset ?? 0);
      const step = Math.max(1, Math.ceil(memoryPayload.length / 2));
      const slice = memoryPayload.subarray(offset, Math.min(memoryPayload.length, offset + step));
      send({
        type: "response",
        request_seq: req.seq,
        command: req.command,
        success: true,
        body: { address: req.arguments.memoryReference, data: slice.toString("base64") },
      });
      return;
    }
    case "disconnect":
      send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
      process.exit(0);
  }
}
`;
  writeFileSync(scriptPath, source, "utf8");
  chmodSync(scriptPath, 0o755);
  return {
    scriptPath,
    readLog: () =>
      readFileSync(logPath, "utf8")
        .trim()
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { command: string; arguments: Record<string, unknown> }),
    clearLog: () => writeFileSync(logPath, "", "utf8"),
  };
}

function setupIosHarness(options?: { foreground?: boolean; heartbeatMs?: number }) {
  const dir = mkdtempSync(join(tmpdir(), "muse-ios-eval-test-"));
  const deviceId = "00008110-0011223344556677";
  const appId = "io.github.mimichunterz.mobileuse.demo";
  const registry = new Registry(join(dir, "artifacts"));
  registry.updateDevices([
    { id: deviceId, platform: "ios", model: "iPhone 16", osVersion: "18.0", state: "online" },
  ]);
  const backend: DeviceDiscoveryBackend = {
    watchDevices: (cb) => {
      cb([]);
      return { close() {} };
    },
    listAppSockets: async () => [],
    openForward: async () => ({ path: "", async close() {} }),
    drainForwards: async () => {},
  };
  const hbMs = options?.heartbeatMs ?? 5000;
  const link = new AppLink(backend, registry, {
    daemonVersion: "0.1.0",
    heartbeatIntervalMs: hbMs,
    heartbeatTimeoutMs: hbMs * 2,
  });
  const locks = new LockManager();
  const { lockId } = locks.acquire(deviceId);

  const [daemonSide, sdkSide] = duplexPair();
  const daemonRpc = new RpcConnection(daemonSide, {
    heartbeat:
      (options?.foreground ?? true) ? { intervalMs: hbMs, timeoutMs: hbMs * 2 } : undefined,
  });
  const sdkRpc = new RpcConnection(sdkSide);
  const releasedPins: string[] = [];
  let resolveCount = 0;

  sdkRpc.onEvent((ev) => {
    if (ev.method === SdkMethod.PING && ev.params && typeof ev.params.ts === "number") {
      // Simulate process frozen while attached if freezePings is enabled.
      if (!state.freezePings) {
        sdkRpc.sendEvent(SdkMethod.PONG, { ts: ev.params.ts });
      }
    }
  });

  const state = { freezePings: false };

  sdkRpc.onRequest(async (request): Promise<JsonValue> => {
    if (request.method === SdkMethod.RUNTIME_RESOLVE) {
      resolveCount += 1;
      const target = (request.params as { target: { kind: string } }).target;
      if (target.kind === "unbound") {
        return { session: 3, bridgeModule: "MobileUseCore" };
      }
      return {
        session: 3,
        bridgeModule: "MobileUseCore",
        pinId: "pin-1",
        address: "0x600002c481c0",
      };
    }
    if (request.method === SdkMethod.RUNTIME_RELEASE) {
      const pinId = (request.params as { pinId: string }).pinId;
      releasedPins.push(pinId);
      return { released: true };
    }
    throw new Error(`Unexpected method ${request.method}`);
  });

  const hello: SessionHelloParams = {
    protocol: PROTOCOL_VERSION,
    sdk: { version: "0.1.0", platform: "ios" },
    app: { id: appId, name: "Demo", version: "1.0", pid: 4242 },
    device: { osVersion: "18.0", model: "iPhone 16", simulatorUdid: deviceId },
    screen: { width: 393, height: 852, unit: "pt", scale: 3, rotation: 0 },
    modules: [
      {
        name: SdkModule.RUNTIME.NAME,
        version: 1,
        methods: [SdkModule.RUNTIME.RESOLVE, SdkModule.RUNTIME.RELEASE],
      },
    ],
    foreground: options?.foreground ?? true,
  };

  registry.registerApp({
    socketKey: "127.0.0.1:27100",
    deviceId,
    appId,
    pid: 4242,
    hello,
    foreground: options?.foreground ?? true,
    connection: daemonRpc,
  });

  const cleanup = () => {
    daemonRpc.close();
    sdkRpc.close();
    rmSync(dir, { recursive: true, force: true });
  };

  return {
    dir,
    deviceId,
    lockId,
    locks,
    registry,
    link,
    daemonRpc,
    releasedPins,
    state,
    getResolveCount: () => resolveCount,
    cleanup,
  };
}

describe("executeEval on iOS via lldb-dap", () => {
  it("runs 3-phase resolve/evaluate/readMemory/release, selects host vs worker frames, and suspends heartbeats", async () => {
    const harness = setupIosHarness({ heartbeatMs: 40 });
    const prevDap = process.env.MUSE_LLDB_DAP;
    const prevMode = process.env.TEST_DAP_MODE;
    const dap = createDapAdapterScript(harness.dir);
    dap.clearLog();
    process.env.MUSE_LLDB_DAP = dap.scriptPath;
    onTestFinished(() => {
      if (prevDap === undefined) delete process.env.MUSE_LLDB_DAP;
      else process.env.MUSE_LLDB_DAP = prevDap;
      if (prevMode === undefined) delete process.env.TEST_DAP_MODE;
      else process.env.TEST_DAP_MODE = prevMode;
      harness.cleanup();
    });

    // Freeze pong responses during attach (> 2x 40ms heartbeat timeout) to verify heartbeat suspension.
    process.env.TEST_DAP_MODE = "slow";
    harness.state.freezePings = true;
    const handle = "obj_0123456789abcdef0123456789abcdef";
    const mainRes = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        target: handle,
        thread: "main",
        code: "return self",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
    );
    harness.state.freezePings = false;

    expect(harness.daemonRpc.isClosed).toBe(false);
    expect(mainRes).toEqual({
      target: handle,
      thread: "main",
      value: { greeting: "你好", worker: false },
    });
    expect(harness.releasedPins).toEqual(["pin-1"]);

    const mainLog = dap.readLog();
    const evalCmd = mainLog.find((entry) => entry.command === "evaluate");
    // Must skip MobileUse.swift SDK frame (id 11) and select host Demo.swift frame (id 12).
    expect(evalCmd?.arguments.frameId).toBe(12);
    expect(evalCmd?.arguments.context).toBe("watch");
    expect(
      mainLog.some(
        (entry) =>
          entry.command === "disconnect" &&
          entry.arguments.terminateDebuggee === false &&
          entry.arguments.suspendDebuggee === false,
      ),
    ).toBe(true);

    // Verify worker thread frame selection (id 91).
    dap.clearLog();
    process.env.TEST_DAP_MODE = "worker";
    const workerRes = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        thread: "worker",
        code: "Thread.isMainThread",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
    );
    expect(workerRes).toEqual({
      thread: "worker",
      value: { greeting: "你好", worker: true },
    });
    expect(dap.readLog().find((e) => e.command === "evaluate")?.arguments.frameId).toBe(91);

    // Verify heartbeat was restored after detach and connection stays healthy when answering pings.
    await sleep(120);
    expect(harness.daemonRpc.isClosed).toBe(false);
  });

  it("rejects background apps before resolving or spawning lldb-dap", async () => {
    const harness = setupIosHarness({ foreground: false });
    onTestFinished(() => harness.cleanup());

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          thread: "main",
          code: "1 + 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { execution: "not_started" },
    });
    expect(harness.getResolveCount()).toBe(0);
  });

  it("maps compile errors, thrown Swift errors, runtime traps, debugger conflicts, and timeouts accurately", async () => {
    const harness = setupIosHarness();
    const prevDap = process.env.MUSE_LLDB_DAP;
    const prevMode = process.env.TEST_DAP_MODE;
    const dap = createDapAdapterScript(harness.dir);
    dap.clearLog();
    process.env.MUSE_LLDB_DAP = dap.scriptPath;
    onTestFinished(() => {
      if (prevDap === undefined) delete process.env.MUSE_LLDB_DAP;
      else process.env.MUSE_LLDB_DAP = prevDap;
      if (prevMode === undefined) delete process.env.TEST_DAP_MODE;
      else process.env.TEST_DAP_MODE = prevMode;
      harness.cleanup();
    });

    const handle = "obj_0123456789abcdef0123456789abcdef";
    const run = (timeoutMs = 5000) =>
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: handle,
          thread: "main",
          code: "unknownSymbol()",
          deadlineMs: Date.now() + timeoutMs,
        },
        timeoutMs,
        new AbortController().signal,
      );

    process.env.TEST_DAP_MODE = "compile_error";
    await expect(run()).rejects.toMatchObject({
      code: "COMPILE_ERROR",
      data: { execution: "not_started" },
      message: expect.stringContaining("cannot find 'unknownSymbol'"),
    });

    process.env.TEST_DAP_MODE = "err";
    await expect(run()).rejects.toMatchObject({
      code: "EVAL_FAILED",
      data: { execution: "failed" },
      message: expect.stringContaining("校验失败"),
    });

    process.env.TEST_DAP_MODE = "trap";
    await expect(run()).rejects.toMatchObject({
      code: "EVAL_FAILED",
      data: { execution: "failed" },
      message: expect.stringContaining("EXC_BREAKPOINT"),
    });

    process.env.TEST_DAP_MODE = "busy";
    await expect(run()).rejects.toMatchObject({
      code: "DEVICE_BUSY",
      data: { execution: "not_started" },
    });

    dap.clearLog();
    process.env.TEST_DAP_MODE = "slow";
    await expect(run(120)).rejects.toMatchObject({
      code: "TIMEOUT",
      data: { execution: "unknown" },
    });
    // Must still send clean disconnect(terminateDebuggee: false) and release pin after timeout.
    await expect
      .poll(() => dap.readLog().some((entry) => entry.command === "disconnect"))
      .toBe(true);
    await expect.poll(() => harness.releasedPins.length).toBe(5);
  });
});
