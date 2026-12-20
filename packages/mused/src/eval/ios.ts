import { type ChildProcessByStdio, execFile, spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import {
  type EvalParams,
  type EvalValue,
  type IosEvalReleaseParams,
  type IosEvalResolveParams,
  isEvalValue,
  isIosEvalReleaseResult,
  isIosEvalResolveResult,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import type { AppLink } from "../session/app-link.ts";
import { type ConnectedApp, type Registry, requireForeground } from "../session/registry.ts";

const execFileAsync = promisify(execFile);
const WORKER_THREAD_NAME = "io.github.mimichunterz.mobileuse.eval-worker";
const DETACH_GRACE_MS = 1500;
const KILL_GRACE_MS = 500;
const MEMORY_CHUNK_BYTES = 256 * 1024;

let cachedLldbDap: Promise<string> | undefined;

async function resolveLldbDap(): Promise<string> {
  const override = process.env.MUSE_LLDB_DAP?.trim();
  if (override) return override;
  if (process.platform !== "darwin") {
    throw new RpcProtocolError("UNSUPPORTED", "iOS eval requires macOS with Xcode lldb-dap");
  }
  cachedLldbDap ??= execFileAsync("xcrun", ["--find", "lldb-dap"], { encoding: "utf8" })
    .then(({ stdout }) => {
      const resolved = stdout.trim();
      if (!resolved) throw new Error("Empty lldb-dap path");
      return resolved;
    })
    .catch((err) => {
      cachedLldbDap = undefined;
      throw new RpcProtocolError(
        "UNSUPPORTED",
        `lldb-dap not found (${err instanceof Error ? err.message : String(err)})`,
      );
    });
  return cachedLldbDap;
}

function skipNestedBlockComment(code: string, from: number): number {
  const delimiters = /\/\*|\*\//g;
  delimiters.lastIndex = from;
  let depth = 1;
  while (depth > 0) {
    const next = delimiters.exec(code);
    if (!next) throw new RpcProtocolError("COMPILE_ERROR", "Unterminated Swift comment");
    depth += next[0] === "/*" ? 1 : -1;
  }
  return delimiters.lastIndex;
}

function skipTrivia(code: string, start: number, allowNewlines: boolean): number {
  const trivia = allowNewlines ? /\s+|\/\/[^\r\n]*|\/\*/y : /[^\S\r\n]+|\/\/[^\r\n]*|\/\*/y;
  let offset = start;
  while (offset < code.length) {
    trivia.lastIndex = offset;
    const token = trivia.exec(code)?.[0];
    if (!token) break;
    offset = trivia.lastIndex;
    if (token === "/*") {
      offset = skipNestedBlockComment(code, offset);
    }
  }
  return offset;
}

function stripComments(segment: string): string {
  let out = "";
  let i = 0;
  while (i < segment.length) {
    if (segment[i] === "/" && segment[i + 1] === "/") {
      i += 2;
      while (i < segment.length && segment[i] !== "\n" && segment[i] !== "\r") i += 1;
      out += " ";
      continue;
    }
    if (segment[i] === "/" && segment[i + 1] === "*") {
      i = skipNestedBlockComment(segment, i + 2);
      out += " ";
      continue;
    }
    out += segment[i];
    i += 1;
  }
  return out;
}

function isRedundantPlatformImport(statement: string): boolean {
  const normalized = stripComments(statement).replace(/;$/, "").trim().replace(/\s+/g, " ");
  return normalized === "import Foundation" || normalized === "import UIKit";
}

function parseSwiftHeader(code: string): { imports: string[]; bodyStart: number } {
  const attrRe = /@(?:testable|preconcurrency|_exported)(?=\s|\/\*)/y;
  const importRe = /import(?=\s|\/\*)/y;
  const imports: string[] = [];
  let offset = 0;

  while (offset < code.length) {
    offset = skipTrivia(code, offset, true);
    const stmtStart = offset;

    while (offset < code.length) {
      attrRe.lastIndex = offset;
      if (!attrRe.exec(code)) break;
      offset = skipTrivia(code, attrRe.lastIndex, true);
    }

    importRe.lastIndex = offset;
    if (!importRe.exec(code)) {
      offset = stmtStart;
      break;
    }

    offset = importRe.lastIndex;
    while (offset < code.length) {
      offset = skipTrivia(code, offset, false);
      const ch = code[offset];
      if (ch === undefined || ch === "\n" || ch === "\r") break;
      if (ch === ";") {
        offset += 1;
        break;
      }
      offset += 1;
    }

    const rawStmt = code.slice(stmtStart, offset).trim();
    if (rawStmt && !isRedundantPlatformImport(rawStmt)) {
      imports.push(rawStmt);
    }
  }

  return { imports, bodyStart: offset };
}

export function wrapSwiftSnippet(
  code: string,
  options: { session: number; bridgeModule: string; address?: string },
): string {
  const { imports, bodyStart } = parseSwiftHeader(code);
  const body = code.slice(bodyStart);
  if (skipTrivia(body, 0, true) >= body.length) {
    throw new RpcProtocolError("INVALID_ARGS", "Expected a Swift snippet");
  }
  const selfExpr = options.address ? `MobileUseEvalBridge.object(at: ${options.address})` : "nil";
  return [
    "import UIKit",
    `import ${options.bridgeModule}`,
    ...imports,
    "({ () -> String in",
    "  let app = UIApplication.shared",
    `  let \`self\`: AnyObject? = ${selfExpr}`,
    `  return MobileUseEvalBridge.evaluate(session: ${options.session}) {`,
    body,
    "  }",
    "}())",
  ].join("\n");
}

interface DapMessage {
  type: "request" | "response" | "event";
  seq: number;
  request_seq?: number;
  command?: string;
  event?: string;
  success?: boolean;
  message?: string;
  body?: Record<string, unknown>;
}

class DapFailureError extends Error {
  constructor(
    public readonly command: string,
    message: string,
  ) {
    super(message);
    this.name = "DapFailureError";
  }
}

class LldbDapClient {
  private readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  private readonly pending = new Map<
    number,
    {
      command: string;
      resolve: (body: Record<string, unknown>) => void;
      reject: (err: Error) => void;
    }
  >();
  private readonly eventWaiters = new Map<string, Array<(body: Record<string, unknown>) => void>>();
  private readonly seenEvents = new Map<string, Record<string, unknown>>();
  private readonly closedPromise: Promise<void>;
  private buffer: Buffer = Buffer.alloc(0);
  private stderrText = "";
  private nextSeq = 1;
  private closed = false;

  constructor(binaryPath: string) {
    this.child = spawn(binaryPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    this.child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk: Buffer) => {
      if (this.stderrText.length < 8192) {
        this.stderrText += chunk.toString("utf8");
      }
    });
    this.closedPromise = new Promise<void>((resolve) => {
      const finish = (err?: Error) => {
        if (this.closed) return;
        this.closed = true;
        const reason =
          err ??
          new RpcProtocolError(
            "DISCONNECTED",
            this.stderrText.trim() || "lldb-dap terminated unexpectedly",
          );
        for (const req of this.pending.values()) req.reject(reason);
        this.pending.clear();
        resolve();
      };
      this.child.once("error", (err) =>
        finish(new RpcProtocolError("INTERNAL", `Failed to run lldb-dap: ${err.message}`)),
      );
      this.child.once("close", () => finish());
    });
  }

  private onStdout(chunk: Buffer): void {
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match?.[1]) {
        this.failAll(
          new RpcProtocolError("PROTOCOL_MISMATCH", "Malformed DAP header from lldb-dap"),
        );
        return;
      }
      const length = Number(match[1]);
      const bodyStart = headerEnd + 4;
      const bodyEnd = bodyStart + length;
      if (this.buffer.length < bodyEnd) return;

      const raw = this.buffer.subarray(bodyStart, bodyEnd).toString("utf8");
      this.buffer = this.buffer.subarray(bodyEnd);

      let msg: DapMessage;
      try {
        msg = JSON.parse(raw) as DapMessage;
      } catch {
        this.failAll(new RpcProtocolError("PROTOCOL_MISMATCH", "Malformed DAP JSON from lldb-dap"));
        return;
      }
      this.handleMessage(msg);
    }
  }

  private failAll(error: Error): void {
    for (const req of this.pending.values()) req.reject(error);
    this.pending.clear();
  }

  private handleMessage(msg: DapMessage): void {
    if (msg.type === "response" && msg.request_seq !== undefined) {
      const entry = this.pending.get(msg.request_seq);
      if (!entry) return;
      this.pending.delete(msg.request_seq);
      if (msg.success) {
        entry.resolve(msg.body ?? {});
      } else {
        const errBody = msg.body?.error as { format?: string } | undefined;
        const detail = msg.message || errBody?.format || `${entry.command} failed`;
        entry.reject(new DapFailureError(entry.command, detail));
      }
      return;
    }

    if (msg.type === "event" && msg.event) {
      const body = msg.body ?? {};
      this.seenEvents.set(msg.event, body);
      const waiters = this.eventWaiters.get(msg.event);
      if (waiters) {
        this.eventWaiters.delete(msg.event);
        for (const waiter of waiters) waiter(body);
      }
      if (msg.event === "terminated" || msg.event === "exited") {
        const stoppedWaiters = this.eventWaiters.get("stopped");
        if (stoppedWaiters) {
          this.eventWaiters.delete("stopped");
          this.failAll(new RpcProtocolError("DISCONNECTED", "Target process exited during attach"));
        }
      }
    }
  }

  waitForEvent(event: string, signal: AbortSignal): Promise<Record<string, unknown>> {
    signal.throwIfAborted();
    const existing = this.seenEvents.get(event);
    if (existing) {
      this.seenEvents.delete(event);
      return Promise.resolve(existing);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const onEvent = (body: Record<string, unknown>) => {
        if (settled) return;
        settled = true;
        cleanup[Symbol.dispose]();
        resolve(body);
      };
      const cleanup = addAbortListener(signal, () => {
        if (settled) return;
        settled = true;
        const list = this.eventWaiters.get(event);
        if (list) {
          const idx = list.indexOf(onEvent);
          if (idx >= 0) list.splice(idx, 1);
        }
        reject(signal.reason);
      });
      const list = this.eventWaiters.get(event) ?? [];
      list.push(onEvent);
      this.eventWaiters.set(event, list);
    });
  }

  request(
    command: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
    onWrite?: () => void,
  ): Promise<Record<string, unknown>> {
    signal?.throwIfAborted();
    if (this.closed || !this.child.stdin.writable) {
      return Promise.reject(new RpcProtocolError("DISCONNECTED", "lldb-dap stdin is closed"));
    }
    const seq = this.nextSeq++;
    const payload = JSON.stringify({ seq, type: "request", command, arguments: args });
    const packet = `Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`;

    return new Promise((resolve, reject) => {
      let cleanup: Disposable | undefined;
      if (signal) {
        cleanup = addAbortListener(signal, () => {
          if (this.pending.delete(seq)) {
            reject(signal.reason);
          }
        });
      }
      this.pending.set(seq, {
        command,
        resolve: (body) => {
          cleanup?.[Symbol.dispose]();
          resolve(body);
        },
        reject: (err) => {
          cleanup?.[Symbol.dispose]();
          reject(err);
        },
      });
      onWrite?.();
      this.child.stdin.write(packet, (err) => {
        if (err && this.pending.delete(seq)) {
          cleanup?.[Symbol.dispose]();
          reject(
            new RpcProtocolError("DISCONNECTED", `Failed writing DAP request: ${err.message}`),
          );
        }
      });
    });
  }

  async detachAndClose(shouldDisconnect: boolean): Promise<void> {
    if (!this.closed && shouldDisconnect && this.child.stdin.writable) {
      const grace = AbortSignal.timeout(DETACH_GRACE_MS);
      await this.request(
        "disconnect",
        { terminateDebuggee: false, suspendDebuggee: false },
        grace,
      ).catch(() => {});
      this.child.stdin.end();
      await Promise.race([
        this.closedPromise,
        new Promise<void>((resolve) => setTimeout(resolve, KILL_GRACE_MS)),
      ]);
    }
    if (!this.closed) {
      this.child.kill("SIGTERM");
      await Promise.race([
        this.closedPromise,
        new Promise<void>((resolve) => setTimeout(resolve, KILL_GRACE_MS)),
      ]);
    }
    if (!this.closed) {
      this.child.kill("SIGKILL");
      await this.closedPromise;
    }
  }
}

interface DapStackFrame {
  id: number;
  name?: string;
  source?: { name?: string; path?: string };
}

function isMobileUseSdkSource(sourcePath: string): boolean {
  const normalized = sourcePath.replaceAll("\\", "/");
  return (
    normalized.includes("/sdk/ios/Sources/MobileUse") ||
    normalized.includes("/mobileuse_flutter/Sources/")
  );
}

function selectTargetFrame(frames: DapStackFrame[], thread: EvalParams["thread"]): DapStackFrame {
  const first = frames[0];
  if (!first) {
    throw new RpcProtocolError("INTERNAL", `No stack frames found on ${thread} thread`);
  }
  if (thread === "worker") {
    return (
      frames.find((f) => f.source?.path?.endsWith(".swift")) ??
      frames.find((f) => f.name?.includes("MobileUseEvalBridge")) ??
      first
    );
  }
  return (
    frames.find(
      (f) => f.source?.path?.endsWith(".swift") && !isMobileUseSdkSource(f.source.path),
    ) ??
    frames.find((f) => f.name?.includes(".$main(") || f.name === "main") ??
    frames.find((f) => f.source?.path?.endsWith(".swift")) ??
    first
  );
}

function mapAttachFailure(err: unknown): never {
  if (err instanceof RpcProtocolError) throw err;
  const message = err instanceof Error ? err.message : String(err);
  if (/already being debugged|attach failed.*busy|resource busy/i.test(message)) {
    throw new RpcProtocolError("DEVICE_BUSY", message);
  }
  if (/no such process|unable to find process|invalid pid/i.test(message)) {
    throw new RpcProtocolError("DISCONNECTED", message);
  }
  throw new RpcProtocolError("INTERNAL", `Failed to attach debugger: ${message}`);
}

function mapEvaluateFailure(err: unknown): never {
  if (err instanceof RpcProtocolError) throw err;
  if (err instanceof DapFailureError) {
    const msg = err.message;
    if (
      /Expression execution was interrupted|Execution was interrupted|process exited|signal SIG|EXC_/i.test(
        msg,
      )
    ) {
      throw new RpcProtocolError("EVAL_FAILED", msg, { execution: "failed" });
    }
    if (/timed out/i.test(msg)) {
      throw new RpcProtocolError("TIMEOUT", msg, { execution: "unknown" });
    }
    throw new RpcProtocolError("COMPILE_ERROR", msg, { execution: "not_started" });
  }
  throw err;
}

async function readAllMemory(
  dap: LldbDapClient,
  ptrDecimal: string,
  byteCount: number,
  signal: AbortSignal,
): Promise<Buffer> {
  if (byteCount === 0) return Buffer.alloc(0);
  const memoryReference = `0x${BigInt(ptrDecimal).toString(16)}`;
  const chunks: Buffer[] = [];
  let offset = 0;
  while (offset < byteCount) {
    const want = Math.min(MEMORY_CHUNK_BYTES, byteCount - offset);
    const body = await dap.request("readMemory", { memoryReference, offset, count: want }, signal);
    const b64 = typeof body.data === "string" ? body.data : "";
    const chunk = Buffer.from(b64, "base64");
    if (chunk.length === 0) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Empty memory read from target process", {
        execution: "unknown",
      });
    }
    chunks.push(chunk);
    offset += chunk.length;
  }
  return Buffer.concat(chunks).subarray(0, byteCount);
}

export async function executeIosEval(options: {
  deviceId: string;
  app: ConnectedApp;
  registry: Registry;
  link: AppLink;
  params: EvalParams;
  deadline: number;
  active: AbortSignal;
  timeoutError: RpcProtocolError;
  onSent: () => void;
}): Promise<EvalValue> {
  const { deviceId, app, registry, link, params, deadline, active, timeoutError, onSent } = options;
  requireForeground(app);

  const lldbDap = await resolveLldbDap();
  active.throwIfAborted();

  const { target, thread } = params;
  const node = target?.startsWith("@")
    ? registry.snapshotStore(app).locateTarget(app.connection, Number(target.slice(1)))
    : undefined;

  // Validate syntax/comments locally before touching the target process.
  wrapSwiftSnippet(params.code, { session: 1, bridgeModule: "MobileUse" });

  const resolveSignal = AbortSignal.any([active, app.connection.closedSignal]);
  const resolveReq: IosEvalResolveParams = {
    target: node
      ? { kind: "node", localId: node.localId }
      : target
        ? { kind: "object", handle: target }
        : { kind: "unbound" },
  };
  const remainingBeforeResolve = deadline - Date.now();
  if (remainingBeforeResolve <= 0) throw timeoutError;

  let resolvedRaw: unknown;
  try {
    resolvedRaw = await app.connection.request(SdkMethod.RUNTIME_RESOLVE, resolveReq, {
      timeoutMs: remainingBeforeResolve,
      signal: resolveSignal,
    });
  } catch (err) {
    active.throwIfAborted();
    if (app.connection.isClosed) {
      throw new RpcProtocolError(
        target ? "STALE_REF" : "DISCONNECTED",
        "Session closed during target resolution",
      );
    }
    throw err;
  }

  if (!isIosEvalResolveResult(Boolean(target), resolvedRaw)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval resolve result");
  }
  const resolved = resolvedRaw;
  const expression = wrapSwiftSnippet(params.code, {
    session: resolved.session,
    bridgeModule: resolved.bridgeModule,
    address: resolved.address,
  });

  if (registry.resolveApp(deviceId, params.app) !== app || app.connection.isClosed) {
    throw new RpcProtocolError(
      target ? "STALE_REF" : "DISCONNECTED",
      "App changed before debugger attach",
    );
  }
  requireForeground(app);

  const restoreHeartbeat = link.suspendHeartbeat(app);
  const dap = new LldbDapClient(lldbDap);
  let attachRequested = false;

  try {
    const preSendSignal = AbortSignal.any([active, app.connection.closedSignal]);
    const checkPreSendAbort = () => {
      active.throwIfAborted();
      if (app.connection.isClosed) {
        throw new RpcProtocolError(
          target ? "STALE_REF" : "DISCONNECTED",
          "Session closed before evaluation started",
        );
      }
    };

    try {
      await dap.request(
        "initialize",
        {
          adapterID: "mobileuse",
          clientID: "mobileuse",
          pathFormat: "path",
          linesStartAt1: true,
          columnsStartAt1: true,
        },
        preSendSignal,
      );

      const initializedWait = dap.waitForEvent("initialized", preSendSignal);
      const stoppedWait = dap.waitForEvent("stopped", preSendSignal);
      // Prevent unhandled rejection if attach fails before initialized/stopped resolve.
      initializedWait.catch(() => {});
      stoppedWait.catch(() => {});

      attachRequested = true;
      const attachPromise = dap.request(
        "attach",
        { pid: app.pid, stopOnEntry: true },
        preSendSignal,
      );
      const configDonePromise = initializedWait.then(() =>
        dap.request("configurationDone", {}, preSendSignal),
      );
      configDonePromise.catch(() => {});

      await attachPromise;
      await Promise.all([configDonePromise, stoppedWait]);
    } catch (err) {
      checkPreSendAbort();
      mapAttachFailure(err);
    }

    let frame: DapStackFrame;
    try {
      const threadsBody = await dap.request("threads", {}, preSendSignal);
      const threads = Array.isArray(threadsBody.threads)
        ? (threadsBody.threads as Array<{ id: number; name?: string }>)
        : [];
      const targetThread =
        thread === "worker" ? threads.find((t) => t.name === WORKER_THREAD_NAME) : threads[0];
      if (!targetThread) {
        throw new RpcProtocolError(
          "INTERNAL",
          thread === "worker" ? "Eval worker thread unavailable" : "Main thread unavailable",
        );
      }
      const stackBody = await dap.request(
        "stackTrace",
        { threadId: targetThread.id, startFrame: 0, levels: thread === "worker" ? 32 : 64 },
        preSendSignal,
      );
      const frames = Array.isArray(stackBody.stackFrames)
        ? (stackBody.stackFrames as DapStackFrame[])
        : [];
      frame = selectTargetFrame(frames, thread);
    } catch (err) {
      checkPreSendAbort();
      throw err;
    }

    if (deadline - Date.now() <= 0) throw timeoutError;
    checkPreSendAbort();

    const evalSignal = AbortSignal.any([active, app.connection.closedSignal]);
    let evalBody: Record<string, unknown>;
    try {
      evalBody = await dap.request(
        "evaluate",
        { expression, frameId: frame.id, context: "watch" },
        evalSignal,
        onSent,
      );
    } catch (err) {
      active.throwIfAborted();
      if (app.connection.isClosed) {
        throw new RpcProtocolError("DISCONNECTED", "Session closed during evaluation");
      }
      mapEvaluateFailure(err);
    }

    const summary = typeof evalBody.result === "string" ? evalBody.result : "";
    const match = /(OK|ERR):(\d+):(\d+)/.exec(summary);
    if (!match?.[1] || !match[2] || !match[3]) {
      throw new RpcProtocolError(
        "PROTOCOL_MISMATCH",
        `Unexpected LLDB eval result descriptor: ${summary}`,
        { execution: "unknown" },
      );
    }

    const rawBytes = await readAllMemory(dap, match[2], Number(match[3]), evalSignal);
    if (match[1] === "ERR") {
      throw new RpcProtocolError("EVAL_FAILED", rawBytes.toString("utf8"), {
        execution: "failed",
      });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBytes.toString("utf8"));
    } catch {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Malformed JSON in eval memory buffer", {
        execution: "unknown",
      });
    }
    if (!isEvalValue(parsed)) {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval value payload", {
        execution: "unknown",
      });
    }
    return parsed;
  } finally {
    await dap.detachAndClose(attachRequested);
    restoreHeartbeat();
    if (resolved.pinId && !app.connection.isClosed) {
      const releaseReq: IosEvalReleaseParams = { pinId: resolved.pinId };
      await app.connection
        .request(SdkMethod.RUNTIME_RELEASE, releaseReq, { timeoutMs: 2000 })
        .then((res) => {
          if (!isIosEvalReleaseResult(res)) {
            app.connection.close();
          }
        })
        .catch(() => {});
    }
  }
}
