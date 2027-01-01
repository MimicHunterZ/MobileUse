import { execFile } from "node:child_process";
import { chmodSync, mkdtempSync, readFileSync, rmSync, watch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { duplexPair } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import {
  IOS_EVAL_WORKER_THREAD_NAME,
  type JsonValue,
  PROTOCOL_VERSION,
  SdkMethod,
  SdkModule,
  type SessionHelloParams,
} from "@mimichunterz/mobileuse-protocol";
import { RpcConnection, RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { DeviceDiscoveryBackend } from "../discovery/adb-backend.ts";
import { LockManager } from "../lock-manager.ts";
import { AppLink } from "../session/app-link.ts";
import { type ConnectedApp, Registry } from "../session/registry.ts";
import { executeEval } from "./execute.ts";
import { executeIosEval, isMobileUseSdkSource, selectTargetFrame } from "./ios.ts";
import { LldbDapClient, lldbLookupError } from "./lldb-dap.ts";
import { type FormatSwiftOptions, formatSwiftSnippet, parseSwiftSnippet } from "./swift.ts";

it("distinguishes a timed-out debugger lookup from a tool that exits with an error", async () => {
  const run = promisify(execFile);
  const delayed = run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { timeout: 50 });
  await expect(delayed.catch(lldbLookupError)).resolves.toMatchObject({ code: "TIMEOUT" });
  const failed = run(process.execPath, ["-e", "process.exit(1)"]);
  await expect(failed.catch(lldbLookupError)).resolves.toMatchObject({ code: "UNSUPPORTED" });
});

function wrapSwiftSnippet(code: string, options: FormatSwiftOptions): string {
  return formatSwiftSnippet(parseSwiftSnippet(code), options, undefined);
}

describe("parseSwiftSnippet and formatSwiftSnippet", () => {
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
      thread: "main",
      pinId: "pin-7",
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

  it("hoists Swift 6 access-level imports and SPI/implementationOnly attributes while keeping declarations in body", () => {
    const code = `public import CoreAnimation
package import SharedModels
internal import InternalKit
fileprivate import LocalHelpers
private import SecretKit
@_spi(Internal) import SpiModule
@_spi(Testing) public import SpiPublicModule
@_spiOnly import OnlySpi
@_implementationOnly import LegacyC
@preconcurrency public import AsyncKit
public func compute() -> Int { 42 }
return compute()`;
    const wrapped = wrapSwiftSnippet(code, {
      session: 4,
      thread: "worker",
      pinId: "pin-4",
      bridgeModule: "MobileUseCore",
    });
    expect(wrapped).toContain(
      [
        "import UIKit",
        "import MobileUseCore",
        "public import CoreAnimation",
        "package import SharedModels",
        "internal import InternalKit",
        "fileprivate import LocalHelpers",
        "private import SecretKit",
        "@_spi(Internal) import SpiModule",
        "@_spi(Testing) public import SpiPublicModule",
        "@_spiOnly import OnlySpi",
        "@_implementationOnly import LegacyC",
        "@preconcurrency public import AsyncKit",
        "({ () -> String in",
      ].join("\n"),
    );
    expect(wrapped).toContain(
      "return MobileUseEvalBridge.evaluate(session: 4) {\npublic func compute() -> Int { 42 }\nreturn compute()",
    );
  });

  it("keeps non-import leading attributes and access modifiers inside the snippet body", () => {
    const wrapped = wrapSwiftSnippet("@MainActor func helper() -> Int { 1 }\nreturn helper()", {
      session: 2,
      thread: "main",
      pinId: "pin-2",
      bridgeModule: "mobileuse_flutter",
    });
    expect(wrapped).toContain("let `self`: AnyObject? = nil");
    expect(wrapped).toContain(
      "return MobileUseEvalBridge.evaluate(session: 2) {\n@MainActor func helper()",
    );

    const privateDecl = wrapSwiftSnippet("private let count = 3\nreturn count", {
      session: 2,
      thread: "worker",
      pinId: "pin-2",
      bridgeModule: "MobileUseCore",
    });
    expect(privateDecl).toContain(
      "return MobileUseEvalBridge.evaluate(session: 2) {\nprivate let count = 3\nreturn count",
    );
  });

  it("rejects empty or comment-only snippets and unterminated block comments", () => {
    expect(() =>
      wrapSwiftSnippet("/* only comment */\nimport Foundation\n// trailing", {
        session: 1,
        thread: "worker",
        pinId: "pin-1",
        bridgeModule: "MobileUse",
      }),
    ).toThrow(/Expected a Swift snippet/);

    expect(() =>
      wrapSwiftSnippet("/* outer /* nested */ missing close", {
        session: 1,
        thread: "worker",
        pinId: "pin-1",
        bridgeModule: "MobileUse",
      }),
    ).toThrow(/Unterminated Swift comment/);
  });

  it("treats multiline block comments after imports as statement terminators without swallowing the body", () => {
    const parsed = parseSwiftSnippet("import CoreGraphics /*\n*/ return 1");
    expect(parsed.imports).toEqual(["import CoreGraphics"]);
    expect(parsed.body.trim()).toBe("return 1");

    const inlineComment = parseSwiftSnippet("import CoreGraphics /* inline */; return 2");
    expect(inlineComment.imports).toEqual(["import CoreGraphics /* inline */;"]);
    expect(inlineComment.body.trim()).toBe("return 2");
  });
});

describe("selectTargetFrame", () => {
  it("skips line 0 synthetic thunk frames and CocoaPods MobileUseSources mirror paths", () => {
    expect(
      isMobileUseSdkSource("/Users/dev/Pods/mobileuse_flutter/MobileUseSources/MobileUse.swift"),
    ).toBe(true);
    expect(
      isMobileUseSdkSource(
        "/Users/dev/DerivedData/SourcePackages/checkouts/MobileUse/Sources/MobileUseCore/Bridge.swift",
      ),
    ).toBe(true);
    expect(isMobileUseSdkSource("/app/Sources/MobileUseDemo/AppDelegate.swift")).toBe(false);

    const frame = selectTargetFrame(
      [
        { id: 1, name: "mach_msg2_trap", line: 0 },
        {
          id: 2,
          name: "@objc closure #1 in HostView.layoutSubviews()",
          line: 0,
          source: { path: "/app/Sources/Host/HostView.swift" },
        },
        {
          id: 3,
          name: "SimulatorSession.handle()",
          line: 42,
          source: { path: "/Users/dev/Pods/mobileuse_flutter/MobileUseSources/Session.swift" },
        },
        {
          id: 4,
          name: "MobileUse.start()",
          line: 18,
          source: {
            path: "/Users/dev/SourcePackages/checkouts/MobileUse/Sources/MobileUse/MobileUse.swift",
          },
        },
        {
          id: 5,
          name: "HostViewController.viewDidAppear(_:)",
          line: 64,
          source: { path: "/app/Sources/Host/HostViewController.swift" },
        },
      ],
      "main",
    );
    expect(frame.id).toBe(5);
  });

  it("falls back to $main when only synthetic line 0 or SDK Swift frames are present", () => {
    const frame = selectTargetFrame(
      [
        { id: 1, name: "mach_msg2_trap", line: 0 },
        {
          id: 2,
          name: "thunk for @escaping",
          line: 0,
          source: { path: "/app/Sources/Host/Thunk.swift" },
        },
        { id: 3, name: "static Demo.$main()", line: 0 },
      ],
      "main",
    );
    expect(frame.id).toBe(3);
  });

  it("prefers host .app $main and Swift frames over non-host C main frames", () => {
    const hostAppMain = selectTargetFrame(
      [
        { id: 1, name: "main", line: 12, source: { path: "/usr/lib/dyld/main.c" } },
        { id: 2, name: "static Other.$main()", line: 0 },
        {
          id: 3,
          name: "static Demo.$main()",
          line: 0,
          moduleId: "/DerivedData/Build/Products/Debug-iphonesimulator/Demo.app/Demo",
        },
      ],
      "main",
    );
    expect(hostAppMain.id).toBe(3);

    const swiftOverCMain = selectTargetFrame(
      [
        { id: 1, name: "main", line: 12, source: { path: "/app/main.m" } },
        {
          id: 2,
          name: "thunk for @escaping",
          line: 0,
          source: { path: "/app/Sources/Host.swift" },
        },
      ],
      "main",
    );
    expect(swiftOverCMain.id).toBe(2);
  });
});

interface FakeDapConfig {
  mode:
    | "ok"
    | "worker"
    | "err"
    | "compile_error"
    | "compile_error_with_exc_echo"
    | "lldb_error_prefix"
    | "dap_internal_error"
    | "trap"
    | "busy"
    | "no_such_process"
    | "slow"
    | "terminated_on_attach"
    | "exit_on_attach"
    | "invalid_thread"
    | "invalid_frame"
    | "null_message"
    | "invalid_event"
    | "mismatched_command"
    | "missing_threads"
    | "invalid_frames"
    | "conflicting_response"
    | "false_failure"
    | "invalid_evaluate_response"
    | "malformed_header"
    | "hold_read_memory";
}

function createDapAdapterScript(dir: string) {
  const scriptPath = join(dir, "fake-lldb-dap.mjs");
  const logPath = join(dir, "dap-events.jsonl");
  const readingPath = join(dir, "reading-memory");
  const configPath = join(dir, "dap-config.json");
  const workerThreadName = IOS_EVAL_WORKER_THREAD_NAME;
  const source = `#!/usr/bin/env node
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const configPath = ${JSON.stringify(configPath)};
const logPath = ${JSON.stringify(logPath)};
const workerThreadName = ${JSON.stringify(workerThreadName)};
const { mode } = JSON.parse(readFileSync(configPath, "utf8"));
let buf = Buffer.alloc(0);
let seq = 0;
const memoryPayload = Buffer.from(
  mode === "err"
    ? "CustomError(reason: \\"校验失败\\")"
    : JSON.stringify({ value: { greeting: "你好", worker: mode === "worker" }, handles: [] }),
  "utf8",
);

function record(entry) {
  appendFileSync(logPath, JSON.stringify(entry) + "\\n");
}

function send(msg) {
  const raw = JSON.stringify(msg === null ? null : { seq: seq++, ...msg });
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
  record({ command: req.command, arguments: req.arguments, receivedAt: Date.now() });
  switch (req.command) {
    case "initialize":
      if (mode === "malformed_header") {
        process.stdout.write("X-Invalid-Header: 123\\r\\n\\r\\n{}");
        return;
      }
      send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
      return;
    case "attach":
      if (mode === "null_message") send(null);
      if (mode === "invalid_event") send({ type: "event", event: 123 });
      if (mode === "mismatched_command") {
        send({ type: "response", request_seq: req.seq, command: "threads", success: true });
      }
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
      if (mode === "no_such_process") {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: false,
          message: "attach failed: no such process",
        });
        return;
      }
      if (mode === "exit_on_attach") {
        send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
        process.exit(1);
      }
      send({ type: "event", event: "initialized", body: {} });
      send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
      return;
    case "configurationDone":
      send({ type: "response", request_seq: req.seq, command: req.command, success: true, body: {} });
      if (mode === "terminated_on_attach") {
        send({ type: "event", event: "terminated", body: {} });
        return;
      }
      send({ type: "event", event: "stopped", body: { reason: "entry", threadId: 2 } });
      return;
    case "threads":
      send({
        type: "response",
        request_seq: req.seq,
        command: req.command,
        success: true,
        body: {
          threads: mode === "missing_threads" ? undefined : [
            { id: 7, name: "com.apple.uikit.eventfetch-thread" },
            { id: mode === "invalid_thread" ? "2" : 2, name: "com.apple.main-thread" },
            { id: 9, name: workerThreadName },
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
          stackFrames: mode === "invalid_frames" ? {} :
            req.arguments.threadId === 9
              ? [
                  { id: 90, name: "mach_msg2_trap", line: 0 },
                  {
                    id: 91,
                    name: "MobileUseEvalBridge.evalWorkerEntryPoint",
                    line: 88,
                    source: { path: "/repo/sdk/ios/Sources/MobileUseCore/MobileUseEvalBridge.swift" },
                  },
                ]
              : [
                  { id: 10, name: "mach_msg2_trap", line: 0 },
                  {
                    id: 11,
                    name: "thunk for @callee_guaranteed",
                    line: 0,
                    source: { path: "/app/Sources/Host/Thunk.swift" },
                  },
                  {
                    id: 12,
                    name: "KeyboardObserver.update",
                    line: 25,
                    source: { path: "/Pods/mobileuse_flutter/MobileUseSources/MobileUse.swift" },
                  },
                  {
                    id: mode === "invalid_frame" ? null : 13,
                    name: "static Demo.$main()",
                    line: 14,
                    source: { path: "/app/Sources/Host/Demo.swift" },
                  },
                ],
        },
      });
      return;
    case "evaluate":
      if (["invalid_evaluate_response", "conflicting_response", "false_failure"].includes(mode)) {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: mode === "invalid_evaluate_response" ? "false" : mode !== "false_failure",
          message: mode === "false_failure" ? "error: <EXPR>:8:5: cannot find 'bad' in scope" : undefined,
          body: {
            result: "OK:4398046511104:1",
            error: mode === "conflicting_response" ? { id: 1, format: "error" } : undefined,
          },
        });
        return;
      }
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
      if (mode === "compile_error_with_exc_echo") {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: false,
          message:
            "error: <EXPR>:2:1: error: cannot find 'EXC_BAD_ACCESS' in scope\\nlet msg = \\"timed out\\"; EXC_BAD_ACCESS",
        });
        return;
      }
      if (mode === "lldb_error_prefix") {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: false,
          message: "error: Couldn't allocate memory for expression",
        });
        return;
      }
      if (mode === "dap_internal_error") {
        send({
          type: "response",
          request_seq: req.seq,
          command: req.command,
          success: false,
          message: "Invalid frameId 999",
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
      if (mode === "hold_read_memory") {
        writeFileSync(${JSON.stringify(readingPath)}, "ready");
        return;
      }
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
  writeFileSync(configPath, JSON.stringify({ mode: "ok" } satisfies FakeDapConfig), "utf8");
  writeFileSync(logPath, "", "utf8");
  return {
    scriptPath,
    onReadMemory(listener: () => void) {
      writeFileSync(readingPath, "");
      const watcher = watch(readingPath).once("change", listener);
      onTestFinished(() => watcher.close());
    },
    setMode: (mode: FakeDapConfig["mode"]) =>
      writeFileSync(configPath, JSON.stringify({ mode } satisfies FakeDapConfig), "utf8"),
    readLog: () => {
      const content = readFileSync(logPath, "utf8").trim();
      if (!content) return [];
      return content
        .split("\n")
        .filter(Boolean)
        .map(
          (line) =>
            JSON.parse(line) as {
              command: string;
              arguments: Record<string, unknown>;
              receivedAt: number;
            },
        );
    },
    clearLog: () => writeFileSync(logPath, "", "utf8"),
  };
}

function setupIosHarness(options?: {
  foreground?: boolean;
  heartbeatMs?: number;
  onResolve?: (app: ConnectedApp) => void | Promise<void>;
  onRelease?: () => void | Promise<void>;
  releaseBehavior?: "ok" | "throw" | "invalid";
}) {
  const dir = mkdtempSync(join(tmpdir(), "mobileuse-ios-eval-test-"));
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
  const daemonRpc = new RpcConnection(
    daemonSide,
    (options?.foreground ?? true) ? { heartbeat: { intervalMs: hbMs, timeoutMs: hbMs * 2 } } : {},
  );
  const sdkRpc = new RpcConnection(sdkSide);
  const releasedPins: string[] = [];
  let resolveCount = 0;

  sdkRpc.onEvent((ev) => {
    const { ts } = ev.params ?? {};
    if (ev.method === SdkMethod.PING && typeof ts === "number") {
      // Simulate process frozen while attached if freezePings is enabled.
      if (!state.freezePings) {
        sdkRpc.sendEvent(SdkMethod.PONG, { ts });
      }
    }
  });

  const state = { freezePings: false };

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
        methods: [SdkModule.RUNTIME.RESOLVE, SdkModule.RUNTIME.EXECUTE, SdkModule.RUNTIME.RELEASE],
      },
    ],
    foreground: options?.foreground ?? true,
  };

  const app: ConnectedApp = {
    socketKey: "127.0.0.1:27100",
    deviceId,
    appId,
    pid: 4242,
    hello,
    foreground: options?.foreground ?? true,
    connection: daemonRpc,
  };
  registry.registerApp(app);

  sdkRpc.onRequest(async (request): Promise<JsonValue> => {
    if (request.method === SdkMethod.RUNTIME_RESOLVE) {
      resolveCount += 1;
      await options?.onResolve?.(app);
      const target = (request.params as { target: { kind: string } }).target;
      return {
        session: 3,
        bridgeModule: "MobileUseCore",
        pinId: "pin-1",
        ...(target.kind !== "unbound" && { address: "0x600002c481c0" }),
      };
    }
    if (request.method === SdkMethod.RUNTIME_RELEASE) {
      const pinId = (request.params as { pinId: string }).pinId;
      releasedPins.push(pinId);
      await options?.onRelease?.();
      if (options?.releaseBehavior === "throw") {
        throw new RpcProtocolError("INTERNAL", "release failed");
      }
      if (options?.releaseBehavior === "invalid") {
        return { ok: true };
      }
      return { released: true };
    }
    throw new Error(`Unexpected method ${request.method}`);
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
    app,
    daemonRpc,
    sdkRpc,
    releasedPins,
    state,
    getResolveCount: () => resolveCount,
    cleanup,
  };
}

describe("executeEval on iOS via lldb-dap", () => {
  it("runs 3-phase resolve/evaluate/readMemory/release, selects named main/worker threads and host frames, and suspends heartbeats", async () => {
    let freezeOnAttach = false;
    const harness = setupIosHarness({
      heartbeatMs: 80,
      onResolve: () => {
        if (freezeOnAttach) harness.state.freezePings = true;
      },
      onRelease: () => {
        harness.state.freezePings = false;
      },
    });
    const dap = createDapAdapterScript(harness.dir);
    onTestFinished(() => harness.cleanup());

    // Freeze pong responses only while debugger is attached (> 2x 80ms heartbeat timeout) to verify heartbeat suspension.
    dap.setMode("slow");
    freezeOnAttach = true;
    const handle = "obj_0123456789abcdef0123456789abcdef";
    const mainRes = await executeEval(
      harness.locks,
      harness.registry,
      harness.link,
      {
        lock: harness.lockId,
        device: harness.deviceId,
        target: handle,
        runtime: "native",
        thread: "main",
        code: "return self",
        deadlineMs: Date.now() + 10_000,
      },
      10_000,
      new AbortController().signal,
      { lldbDapPath: dap.scriptPath },
    );
    freezeOnAttach = false;
    harness.state.freezePings = false;

    expect(harness.daemonRpc.isClosed).toBe(false);
    expect(mainRes).toEqual({
      target: handle,
      thread: "main",
      value: { greeting: "你好", worker: false },
    });
    expect(harness.releasedPins).toEqual(["pin-1"]);

    const mainLog = dap.readLog();
    // Must pick com.apple.main-thread (id 2) even when another thread appears first in threads[].
    expect(mainLog.find((entry) => entry.command === "stackTrace")?.arguments).toMatchObject({
      threadId: 2,
    });
    const evalCmd = mainLog.find((entry) => entry.command === "evaluate");
    // Must skip line 0 thunk (11) and MobileUseSources SDK frame (12), selecting Demo.swift (13).
    expect(evalCmd?.arguments).toMatchObject({ frameId: 13, context: "watch" });
    expect(mainLog.find((entry) => entry.command === "disconnect")?.arguments).toMatchObject({
      terminateDebuggee: false,
      suspendDebuggee: false,
    });

    // Verify worker thread frame selection (id 91).
    dap.clearLog();
    dap.setMode("worker");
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
      { lldbDapPath: dap.scriptPath },
    );
    expect(workerRes).toEqual({
      thread: "worker",
      value: { greeting: "你好", worker: true },
    });
    expect(harness.releasedPins).toEqual(["pin-1", "pin-1"]);
    expect(dap.readLog().find((e) => e.command === "evaluate")?.arguments).toMatchObject({
      frameId: 91,
    });

    // Verify heartbeat was restored after detach and connection stays healthy when answering pings.
    await sleep(200);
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

  it("releases pinId when the app moves to background after runtime.resolve", async () => {
    const harness = setupIosHarness({
      onResolve: (app) => {
        app.foreground = false;
      },
    });
    const dap = createDapAdapterScript(harness.dir);
    onTestFinished(() => harness.cleanup());

    const handle = "obj_0123456789abcdef0123456789abcdef";
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: handle,
          runtime: "native",
          thread: "main",
          code: "return self",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { lldbDapPath: dap.scriptPath },
      ),
    ).rejects.toMatchObject({
      code: "APP_NOT_FOREGROUND",
      data: { execution: "not_started" },
    });
    expect(harness.releasedPins).toEqual(["pin-1"]);
    expect(dap.readLog()).toEqual([]);
  });

  function debuggerEval() {
    const harness = setupIosHarness();
    const dap = createDapAdapterScript(harness.dir);
    onTestFinished(() => harness.cleanup());

    const run = () =>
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
        { lldbDapPath: dap.scriptPath },
      );

    return { harness, dap, run };
  }

  it.each([
    ["terminated_on_attach", "configurationDone"],
    ["exit_on_attach", "attach"],
  ] as const)("responds promptly to debugger disconnect on %s", async (mode, trigger) => {
    const { dap, run } = debuggerEval();
    dap.setMode(mode);
    await expect(run()).rejects.toMatchObject({
      code: "DISCONNECTED",
      data: { execution: "not_started" },
    });
    // Measure from the request that triggers disconnection, excluding adapter startup.
    const finishedAt = Date.now();
    const log = dap.readLog();
    const request = log.find((entry) => entry.command === trigger);
    if (!request) throw new Error(`Missing DAP request: ${trigger}`);
    expect(finishedAt - request.receivedAt).toBeLessThan(2000);
    expect(log.some((entry) => entry.command === "evaluate")).toBe(false);
  });

  it("stops on malformed DAP replies", async () => {
    const { dap, run } = debuggerEval();

    for (const mode of [
      "null_message",
      "invalid_event",
      "mismatched_command",
      "missing_threads",
      "invalid_frames",
      "invalid_thread",
      "invalid_frame",
    ] as const) {
      dap.clearLog();
      dap.setMode(mode);
      await expect(run()).rejects.toMatchObject({
        code: "PROTOCOL_MISMATCH",
        data: { execution: "not_started" },
      });
      expect(dap.readLog().some((entry) => entry.command === "evaluate")).toBe(false);
    }

    for (const mode of [
      "invalid_evaluate_response",
      "conflicting_response",
      "false_failure",
    ] as const) {
      dap.clearLog();
      dap.setMode(mode);
      await expect(run()).rejects.toMatchObject({
        code: "PROTOCOL_MISMATCH",
        data: { execution: "unknown" },
      });
      expect(dap.readLog().some((entry) => entry.command === "readMemory")).toBe(false);
    }

    dap.clearLog();
    dap.setMode("malformed_header");
    await expect(run()).rejects.toMatchObject({
      code: "PROTOCOL_MISMATCH",
      data: { execution: "not_started" },
    });
    expect(dap.readLog().some((entry) => entry.command === "disconnect")).toBe(false);
  });

  it("maps SDK disconnect during readMemory to DISCONNECTED rather than INTERNAL", async () => {
    const { harness, dap, run } = debuggerEval();
    dap.setMode("hold_read_memory");
    dap.onReadMemory(() => harness.sdkRpc.close());
    await expect(run()).rejects.toMatchObject({
      code: "DISCONNECTED",
      data: { execution: "unknown" },
    });
    expect(
      dap
        .readLog()
        .map((entry) => entry.command)
        .slice(-2),
    ).toEqual(["readMemory", "disconnect"]);
  });

  it("closes the SDK connection when runtime.release fails or returns an invalid payload", async () => {
    for (const releaseBehavior of ["throw", "invalid"] as const) {
      const harness = setupIosHarness({ releaseBehavior });
      const dap = createDapAdapterScript(harness.dir);
      onTestFinished(() => harness.cleanup());

      const handle = "obj_0123456789abcdef0123456789abcdef";
      const res = await executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: handle,
          runtime: "native",
          thread: "main",
          code: "return self",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { lldbDapPath: dap.scriptPath },
      );

      expect(res.target).toBe(handle);
      expect(harness.releasedPins).toEqual(["pin-1"]);
      expect(harness.daemonRpc.isClosed).toBe(true);
    }
  });

  it("maps compile errors, DAP internal errors, thrown Swift errors, runtime traps, debugger conflicts, and completes cleanup before returning TIMEOUT", async () => {
    const harness = setupIosHarness();
    const dap = createDapAdapterScript(harness.dir);
    onTestFinished(() => harness.cleanup());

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
          runtime: "native",
          thread: "main",
          code: "unknownSymbol()",
          deadlineMs: Date.now() + timeoutMs,
        },
        timeoutMs,
        new AbortController().signal,
        { lldbDapPath: dap.scriptPath },
      );

    dap.setMode("compile_error");
    await expect(run()).rejects.toMatchObject({
      code: "COMPILE_ERROR",
      data: { execution: "not_started" },
      message: expect.stringContaining("cannot find 'unknownSymbol'"),
    });
    const stackReq = dap.readLog().find((entry) => entry.command === "stackTrace");
    expect(stackReq?.arguments).not.toHaveProperty("levels");

    dap.setMode("compile_error_with_exc_echo");
    await expect(run()).rejects.toMatchObject({
      code: "COMPILE_ERROR",
      data: { execution: "not_started" },
    });

    dap.setMode("lldb_error_prefix");
    await expect(run()).rejects.toMatchObject({
      code: "INTERNAL",
      data: { execution: "unknown" },
      message: expect.stringContaining("Couldn't allocate memory"),
    });

    dap.setMode("dap_internal_error");
    await expect(run()).rejects.toMatchObject({
      code: "INTERNAL",
      data: { execution: "unknown" },
      message: expect.stringContaining("Invalid frameId 999"),
    });

    dap.setMode("err");
    await expect(run()).rejects.toMatchObject({
      code: "EVAL_FAILED",
      data: { execution: "failed" },
      message: expect.stringContaining("校验失败"),
    });

    dap.setMode("trap");
    await expect(run()).rejects.toMatchObject({
      code: "EVAL_FAILED",
      data: { execution: "failed" },
      message: expect.stringContaining("EXC_BREAKPOINT"),
    });

    dap.setMode("busy");
    await expect(run()).rejects.toMatchObject({
      code: "DEVICE_BUSY",
      data: { execution: "not_started" },
    });

    // Keep adapter startup off the Eval clock. Expire the real deadline timer after
    // the selected request is written, before the child can deliver its response.
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const timeoutMs = 120;
    const request = LldbDapClient.prototype.request;
    let expireOn: "disconnect" | "evaluate" = "disconnect";
    const spy = vi.spyOn(LldbDapClient.prototype, "request").mockImplementation(function (
      this: LldbDapClient,
      command,
      args,
      signal,
      onWrite,
    ) {
      const response = request.call(this, command, args, signal, onWrite);
      if (command === expireOn) vi.advanceTimersByTime(timeoutMs);
      return response;
    });
    onTestFinished(() => spy.mockRestore());

    dap.setMode("compile_error");
    await expect(run(timeoutMs)).rejects.toMatchObject({
      code: "COMPILE_ERROR",
      data: { execution: "not_started" },
    });
    const evaluation = spy.mock.calls.find(([command]) => command === "evaluate");
    expect(evaluation?.[2].reason).toMatchObject({ code: "TIMEOUT" });

    dap.clearLog();
    expireOn = "evaluate";
    dap.setMode("slow");
    await expect(run(timeoutMs)).rejects.toMatchObject({
      code: "TIMEOUT",
      data: { execution: "unknown" },
    });
    // Disconnect and pin release must already be finished before executeEval resolves with TIMEOUT.
    expect(dap.readLog().some((entry) => entry.command === "disconnect")).toBe(true);
    expect(harness.releasedPins.length).toBe(9);
  });

  it("closes the SDK connection if an in-flight bound runtime.resolve is aborted, while keeping it open on SDK business rejections", async () => {
    const abortHarness = setupIosHarness({
      onResolve: async () => {
        await sleep(250);
      },
    });
    const dap = createDapAdapterScript(abortHarness.dir);
    onTestFinished(() => abortHarness.cleanup());

    await expect(
      executeEval(
        abortHarness.locks,
        abortHarness.registry,
        abortHarness.link,
        {
          lock: abortHarness.lockId,
          device: abortHarness.deviceId,
          target: "obj_0123456789abcdef0123456789abcdef",
          runtime: "native",
          thread: "main",
          code: "return self",
          deadlineMs: Date.now() + 80,
        },
        80,
        new AbortController().signal,
        { lldbDapPath: dap.scriptPath },
      ),
    ).rejects.toMatchObject({
      code: "TIMEOUT",
      data: { execution: "not_started" },
    });
    expect(abortHarness.daemonRpc.isClosed).toBe(true);

    const rejectHarness = setupIosHarness({
      onResolve: () => {
        throw new RpcProtocolError("STALE_REF", "Object collected");
      },
    });
    const rejectDap = createDapAdapterScript(rejectHarness.dir);
    onTestFinished(() => rejectHarness.cleanup());

    await expect(
      executeEval(
        rejectHarness.locks,
        rejectHarness.registry,
        rejectHarness.link,
        {
          lock: rejectHarness.lockId,
          device: rejectHarness.deviceId,
          target: "obj_0123456789abcdef0123456789abcdef",
          runtime: "native",
          thread: "main",
          code: "return self",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { lldbDapPath: rejectDap.scriptPath },
      ),
    ).rejects.toMatchObject({
      code: "STALE_REF",
      data: { execution: "not_started" },
    });
    expect(rejectHarness.daemonRpc.isClosed).toBe(false);
  });

  it("preserves TIMEOUT instead of misreporting STALE_REF when bound runtime.resolve hits request timeout before signal abort", async () => {
    const harness = setupIosHarness({
      onResolve: async () => {
        await sleep(250);
      },
    });
    const dap = createDapAdapterScript(harness.dir);
    onTestFinished(() => harness.cleanup());

    const neverAborted = new AbortController().signal;
    await expect(
      executeIosEval(
        harness.app,
        { kind: "object", handle: "obj_0123456789abcdef0123456789abcdef" },
        { code: "return self", thread: "main" },
        {
          deadline: Date.now() + 40,
          signal: neverAborted,
          timeoutError: new RpcProtocolError("TIMEOUT", "Eval deadline exceeded"),
          isCurrentApp: () => true,
          onSent: () => {},
        },
        {
          suspendHeartbeat: () => harness.link.suspendHeartbeat(harness.app),
          lldbDapPath: dap.scriptPath,
        },
      ),
    ).rejects.toMatchObject({
      code: "TIMEOUT",
    });
    expect(harness.daemonRpc.isClosed).toBe(true);
  });

  it("maps attach no-such-process and pre-resolve session closure to STALE_REF for bound targets and DISCONNECTED for unbound targets", async () => {
    const harness = setupIosHarness();
    const dap = createDapAdapterScript(harness.dir);
    onTestFinished(() => harness.cleanup());

    dap.setMode("no_such_process");
    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          target: "obj_0123456789abcdef0123456789abcdef",
          runtime: "native",
          thread: "main",
          code: "return self",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { lldbDapPath: dap.scriptPath },
      ),
    ).rejects.toMatchObject({
      code: "STALE_REF",
      data: { execution: "not_started" },
    });

    await expect(
      executeEval(
        harness.locks,
        harness.registry,
        harness.link,
        {
          lock: harness.lockId,
          device: harness.deviceId,
          thread: "main",
          code: "return 1",
          deadlineMs: Date.now() + 5000,
        },
        5000,
        new AbortController().signal,
        { lldbDapPath: dap.scriptPath },
      ),
    ).rejects.toMatchObject({
      code: "DISCONNECTED",
      data: { execution: "not_started" },
    });

    harness.daemonRpc.close();
    await expect(
      executeIosEval(
        harness.app,
        { kind: "object", handle: "obj_0123456789abcdef0123456789abcdef" },
        { code: "return self", thread: "main" },
        {
          deadline: Date.now() + 5000,
          signal: new AbortController().signal,
          timeoutError: new RpcProtocolError("TIMEOUT", "Eval deadline exceeded"),
          isCurrentApp: () => true,
          onSent: () => {},
        },
        {
          suspendHeartbeat: () => harness.link.suspendHeartbeat(harness.app),
          lldbDapPath: dap.scriptPath,
        },
      ),
    ).rejects.toMatchObject({
      code: "STALE_REF",
    });
  });

  it("isolates cancelled DAP requests and delivers early or shared events only once", async () => {
    const { dap } = debuggerEval();
    const client = new LldbDapClient(dap.scriptPath);
    const signal = AbortSignal.timeout(5000);
    try {
      const cancelled = new AbortController();
      const first = client.request("initialize", {}, cancelled.signal);
      const waiting = client.waitForEvent("initialized", cancelled.signal);
      cancelled.abort(new Error("cancelled"));
      await expect(first).rejects.toThrow("cancelled");
      await expect(waiting).rejects.toThrow("cancelled");

      // The adapter sends the cancelled response, then initialized, then the attach response.
      await client.request("attach", { pid: 1 }, signal);
      await expect(client.waitForEvent("initialized", signal)).resolves.toEqual({});

      const a = client.waitForEvent("stopped", signal);
      const b = client.waitForEvent("stopped", signal);
      await client.request("configurationDone", {}, signal);
      const stopped = { reason: "entry", threadId: 2 };
      await expect(Promise.all([a, b])).resolves.toEqual([stopped, stopped]);
      const extra = client.waitForEvent("stopped", signal);
      const check = expect(extra).rejects.toMatchObject({ code: "DISCONNECTED" });
      await client.detachAndClose(true);
      await check;
    } finally {
      await client.detachAndClose(false);
    }
  });

  it("does not replay already-consumed DAP events on subsequent waitForEvent calls", async () => {
    const harness = setupIosHarness();
    const dap = createDapAdapterScript(harness.dir);
    onTestFinished(() => harness.cleanup());

    const client = new LldbDapClient(dap.scriptPath);
    try {
      const ac = new AbortController();
      await client.request("initialize", { adapterID: "test" }, ac.signal);
      const initializedWait = client.waitForEvent("initialized", ac.signal);
      await client.request("attach", { pid: 1, stopOnEntry: true }, ac.signal);
      await initializedWait;

      const secondAc = new AbortController();
      const secondWait = client.waitForEvent("initialized", secondAc.signal);
      secondAc.abort(new Error("no_second_event"));
      await expect(secondWait).rejects.toThrow("no_second_event");
    } finally {
      await client.detachAndClose(false);
    }
  });

  it("rejects non-disconnect DAP requests immediately with DISCONNECTED after terminated event", async () => {
    const harness = setupIosHarness();
    const dap = createDapAdapterScript(harness.dir);
    dap.setMode("terminated_on_attach");
    onTestFinished(() => harness.cleanup());

    const client = new LldbDapClient(dap.scriptPath);
    try {
      const ac = new AbortController();
      await client.request("initialize", { adapterID: "test" }, ac.signal);
      const terminatedWait = client.waitForEvent("terminated", ac.signal);
      await client.request("attach", { pid: 1, stopOnEntry: true }, ac.signal);
      await client.request("configurationDone", {}, ac.signal);
      await terminatedWait;

      await expect(client.request("threads", {}, ac.signal)).rejects.toMatchObject({
        code: "DISCONNECTED",
      });
      expect(dap.readLog().some((entry) => entry.command === "threads")).toBe(false);
    } finally {
      await client.detachAndClose(true);
    }
  });

  it.each(["APP_NOT_FOREGROUND", "DEVICE_BUSY"] as const)(
    "preserves pre-send %s when pin release crosses the deadline",
    async (code) => {
      // Adapter startup takes real time. Expire Eval only once the pre-send
      // failure is known and the SDK receives the release request.
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      onTestFinished(() => {
        vi.useRealTimers();
      });
      const timeoutMs = 70;
      const harness = setupIosHarness({
        onResolve: (app) => {
          if (code === "APP_NOT_FOREGROUND") app.foreground = false;
        },
        onRelease: () => {
          vi.advanceTimersByTime(timeoutMs + 1);
        },
      });
      onTestFinished(() => harness.cleanup());
      const dap = createDapAdapterScript(harness.dir);
      if (code === "DEVICE_BUSY") dap.setMode("busy");

      const deadlineMs = Date.now() + timeoutMs;
      await expect(
        executeEval(
          harness.locks,
          harness.registry,
          harness.link,
          {
            lock: harness.lockId,
            device: harness.deviceId,
            target: "obj_0123456789abcdef0123456789abcdef",
            runtime: "native",
            thread: "main",
            code: "return self",
            deadlineMs,
          },
          timeoutMs,
          new AbortController().signal,
          { lldbDapPath: dap.scriptPath },
        ),
      ).rejects.toMatchObject({ code, data: { execution: "not_started" } });
      expect(Date.now()).toBeGreaterThan(deadlineMs);
      expect(harness.releasedPins).toEqual(["pin-1"]);
      expect(harness.daemonRpc.isClosed).toBe(false);
      const commands = dap.readLog().map((entry) => entry.command);
      expect(commands.includes("attach")).toBe(code === "DEVICE_BUSY");
      expect(commands).not.toContain("evaluate");
    },
  );
});
