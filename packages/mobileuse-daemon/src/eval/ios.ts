import {
  type EvalTarget,
  type EvalThread,
  type EvalValue,
  IOS_EVAL_WORKER_THREAD_NAME,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, requireForeground } from "../session/registry.ts";
import {
  checkedEvalValue,
  checkPreSendAbort,
  createEvalSession,
  type EvalControl,
  type EvalSession,
  remainingEvalMs,
  requestNativeEval,
  resolvePinnedTarget,
  sessionClosedError,
  throwIfEvalSessionClosed,
} from "./control.ts";
import {
  DapFailureError,
  type DapStackFrame,
  isDapEntry,
  isDapStackFrame,
  LldbDapClient,
  resolveLldbDap,
} from "./lldb-dap.ts";
import { type AsyncReturnType, type FormatSwiftOptions, formatSwiftSnippet } from "./swift.ts";
import { type ParsedSwiftSnippet, parseSwiftSnippet } from "./swift-parser.ts";

const MEMORY_CHUNK_BYTES = 256 * 1024;

const MOBILEUSE_SDK_SOURCE_RE =
  /\/(?:Sources\/MobileUse(?:Core|Protocol|UIKit|Runtime)?|MobileUseSources|mobileuse_flutter\/Sources)\//;

const SWIFT_EXPR_ERROR_RE =
  /(?:^|\n)\s*(?:<EXPR>:\d+:\d+:\s*error:|error:\s*<EXPR>:\d+:\d+:|error:\s*expression failed to parse\b)/i;

const SWIFT_LINK_ERROR_RE = /^\s*error:\s*failed to load linked library [^\n]+ of module [^\n]+/i;

const SWIFT_COMPILE_PHRASE_RE =
  /(?:^|\b)(?:cannot find|cannot convert|cannot assign|cannot call|unresolved|use of undeclared|expected\s|type of expression|no exact matches|value of type|missing argument|extra argument|no such module|ambiguous use of|invalid redeclaration|consecutive statements|unterminated string literal|expression failed to parse)/i;

export interface IosDebuggerHost {
  suspendHeartbeat: () => () => void;
  lldbDapPath?: string;
}

export function isMobileUseSdkSource(sourcePath: string): boolean {
  return MOBILEUSE_SDK_SOURCE_RE.test(sourcePath.replaceAll("\\", "/"));
}

function hasValidLine(frame: DapStackFrame): boolean {
  return frame.line !== undefined && frame.line > 0;
}

function isSwiftSource(frame: DapStackFrame): boolean {
  return frame.source?.path?.endsWith(".swift") === true;
}

function isNonSdkSource(frame: DapStackFrame): boolean {
  return frame.source?.path === undefined || !isMobileUseSdkSource(frame.source.path);
}

function isHostAppFrame(frame: DapStackFrame): boolean {
  const sourcePath = frame.source?.path?.replaceAll("\\", "/");
  if (sourcePath?.includes(".app/")) return true;
  if (
    typeof frame.moduleId === "string" &&
    frame.moduleId.replaceAll("\\", "/").includes(".app/")
  ) {
    return true;
  }
  return false;
}

function isSwiftMainFrame(frame: DapStackFrame): boolean {
  return frame.name?.includes(".$main(") === true;
}

export function selectTargetFrame(frames: DapStackFrame[], thread: EvalThread): DapStackFrame {
  const first = frames[0];
  if (!first) {
    throw new RpcProtocolError("INTERNAL", `No stack frames found on ${thread} thread`);
  }
  if (thread === "worker") {
    return (
      frames.find((f) => isSwiftSource(f) && hasValidLine(f)) ??
      frames.find((f) => isSwiftSource(f)) ??
      frames.find((f) => f.name?.includes("MobileUseEvalBridge")) ??
      first
    );
  }
  return (
    frames.find((f) => isSwiftSource(f) && hasValidLine(f) && isNonSdkSource(f)) ??
    frames.find((f) => isHostAppFrame(f) && isSwiftMainFrame(f)) ??
    frames.find((f) => isSwiftMainFrame(f) && isNonSdkSource(f)) ??
    frames.find((f) => isSwiftSource(f) && isNonSdkSource(f)) ??
    frames.find((f) => isSwiftSource(f)) ??
    frames.find((f) => isHostAppFrame(f) && f.name === "main") ??
    first
  );
}

function mapAttachFailure(err: unknown, bound: boolean): never {
  if (err instanceof RpcProtocolError) throw err;
  const message = err instanceof Error ? err.message : String(err);
  if (/already being debugged|attach failed.*busy|resource busy/i.test(message)) {
    throw new RpcProtocolError("DEVICE_BUSY", message);
  }
  if (/no such process|unable to find process|invalid pid/i.test(message)) {
    throw sessionClosedError(bound, message);
  }
  throw new RpcProtocolError("INTERNAL", `Failed to attach debugger: ${message}`);
}

function mapEvaluateFailure(err: unknown, mayHaveRun: boolean): never {
  if (err instanceof RpcProtocolError) throw err;
  if (err instanceof DapFailureError) {
    const msg = err.message;
    const execution = mayHaveRun ? "unknown" : "not_started";
    // Match explicit compiler diagnostics before runtime patterns because LLDB echoes source lines.
    if (SWIFT_EXPR_ERROR_RE.test(msg) || SWIFT_LINK_ERROR_RE.test(msg)) {
      throw new RpcProtocolError("COMPILE_ERROR", msg, { execution: "not_started" });
    }
    if (
      mayHaveRun &&
      /Expression execution was interrupted|Execution was interrupted|process exited|signal SIG|EXC_[A-Z_]+/i.test(
        msg,
      )
    ) {
      throw new RpcProtocolError("EVAL_FAILED", msg, { execution: "failed" });
    }
    if (/timed out/i.test(msg)) {
      throw new RpcProtocolError("TIMEOUT", msg, { execution });
    }
    if (SWIFT_COMPILE_PHRASE_RE.test(msg)) {
      throw new RpcProtocolError("COMPILE_ERROR", msg, { execution: "not_started" });
    }
    throw new RpcProtocolError("INTERNAL", msg, { execution });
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
    const { data } = await dap.request(
      "readMemory",
      { memoryReference, offset, count: want },
      signal,
    );
    const b64 = typeof data === "string" ? data : "";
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

interface EvalResultDescriptor {
  tag: "OK" | "ERR";
  address: string;
  byteCount: number;
}

function parseEvalDescriptor(summary: string): EvalResultDescriptor {
  const match = /(OK|ERR):(\d+):(\d+)/.exec(summary);
  if (!match?.[1] || !match[2] || !match[3]) {
    throw new RpcProtocolError(
      "PROTOCOL_MISMATCH",
      `Unexpected LLDB eval result descriptor: ${summary}`,
      { execution: "unknown" },
    );
  }
  return {
    tag: match[1] as "OK" | "ERR",
    address: match[2],
    byteCount: Number(match[3]),
  };
}

interface IosEvalContext extends EvalSession {
  snippet: ParsedSwiftSnippet;
  options: FormatSwiftOptions;
}

async function attachDebugger(
  ctx: IosEvalContext,
  client: LldbDapClient,
  onAttachRequested: () => void,
): Promise<void> {
  const { app, bound, control, sessionSignal } = ctx;
  try {
    await client.request(
      "initialize",
      {
        adapterID: "mobileuse",
        clientID: "mobileuse",
        pathFormat: "path",
        linesStartAt1: true,
        columnsStartAt1: true,
      },
      sessionSignal,
    );

    const initializedWait = client.waitForEvent("initialized", sessionSignal);
    const stoppedWait = client.waitForEvent("stopped", sessionSignal);
    // Prevent unhandled rejection if attach fails before initialized/stopped resolve.
    initializedWait.catch(() => {});
    stoppedWait.catch(() => {});

    onAttachRequested();
    const attachPromise = client.request(
      "attach",
      { pid: app.pid, stopOnEntry: true },
      sessionSignal,
    );
    const configDonePromise = initializedWait.then(() =>
      client.request("configurationDone", {}, sessionSignal),
    );
    configDonePromise.catch(() => {});

    await attachPromise;
    await Promise.all([configDonePromise, stoppedWait]);
  } catch (err) {
    checkPreSendAbort(app, control.signal, bound, "Session closed before evaluation started");
    mapAttachFailure(err, bound);
  }
}

async function selectThreadAndFrame(
  ctx: IosEvalContext,
  client: LldbDapClient,
  thread: EvalThread,
): Promise<DapStackFrame> {
  const { app, bound, control, sessionSignal } = ctx;
  try {
    const { threads } = await client.request("threads", {}, sessionSignal);
    if (!Array.isArray(threads) || !threads.every(isDapEntry))
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid thread from lldb-dap");
    const targetThread =
      thread === "worker"
        ? threads.find((t) => t.name === IOS_EVAL_WORKER_THREAD_NAME)
        : (threads.find((t) => t.name === "com.apple.main-thread" || t.name === "main") ??
          threads[0]);
    if (!targetThread) {
      throw new RpcProtocolError(
        "INTERNAL",
        thread === "worker" ? "Eval worker thread unavailable" : "Main thread unavailable",
      );
    }
    const { stackFrames } = await client.request(
      "stackTrace",
      { threadId: targetThread.id, startFrame: 0 },
      sessionSignal,
    );
    if (!Array.isArray(stackFrames) || !stackFrames.every(isDapStackFrame))
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid stack frame from lldb-dap");
    return selectTargetFrame(stackFrames, thread);
  } catch (err) {
    checkPreSendAbort(app, control.signal, bound, "Session closed before evaluation started");
    throw err;
  }
}

async function evaluateAndReadResult(
  ctx: IosEvalContext,
  client: LldbDapClient,
  frameId: number,
): Promise<EvalValue | undefined> {
  const { app, sessionSignal, snippet, options } = ctx;
  const { signal, onSent } = ctx.control;

  async function evaluate(asyncReturnType: AsyncReturnType | undefined) {
    const expression = formatSwiftSnippet(snippet, options, asyncReturnType);
    let requested = false;
    try {
      const { result } = await client.request(
        "evaluate",
        { expression, frameId, context: "watch" },
        sessionSignal,
        () => {
          requested = true;
        },
      );
      return typeof result === "string" ? result.replace(/^"(.*)"$/, "$1") : "";
    } catch (err) {
      const mayHaveRun = requested && asyncReturnType === undefined;
      if (mayHaveRun) {
        onSent();
        throwIfEvalSessionClosed(app, signal, "Session closed during evaluation");
      } else {
        checkPreSendAbort(app, signal, ctx.bound, "Session closed before evaluation started");
      }
      mapEvaluateFailure(err, mayHaveRun);
    }
  }

  const summary = await evaluate(undefined);
  if (summary === "ASYNC_VOID" || summary === "ASYNC_VALUE") {
    remainingEvalMs(ctx.control);
    const registered = await evaluate(summary === "ASYNC_VOID" ? "Void" : "Any?");
    if (registered === "STALE") {
      throw sessionClosedError(ctx.bound, "Evaluation pin is no longer available");
    }
    if (registered !== "ASYNC") {
      throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid Swift registration result");
    }
    return undefined;
  }
  onSent();
  const descriptor = parseEvalDescriptor(summary);

  let rawBytes: Buffer;
  try {
    rawBytes = await readAllMemory(client, descriptor.address, descriptor.byteCount, sessionSignal);
  } catch (err) {
    throwIfEvalSessionClosed(app, signal, "Session closed while reading eval result");
    throw err;
  }

  if (descriptor.tag === "ERR") {
    throw new RpcProtocolError("EVAL_FAILED", rawBytes.toString("utf8"), {
      execution: "failed",
    });
  }

  let value: unknown;
  try {
    value = JSON.parse(rawBytes.toString("utf8"));
  } catch {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Malformed JSON in eval memory buffer", {
      execution: "unknown",
    });
  }
  return checkedEvalValue(value);
}

async function evaluateWithDebugger(
  ctx: IosEvalContext,
  host: IosDebuggerHost,
  lldbDap: string,
): Promise<EvalValue | undefined> {
  const { app, bound, control } = ctx;
  const restoreHeartbeat = host.suspendHeartbeat();
  let client: LldbDapClient | undefined;
  let attachRequested = false;
  try {
    client = new LldbDapClient(lldbDap);
    await attachDebugger(ctx, client, () => {
      attachRequested = true;
    });
    const frame = await selectThreadAndFrame(ctx, client, ctx.options.thread);
    remainingEvalMs(control);
    checkPreSendAbort(app, control.signal, bound, "Session closed before evaluation started");
    return await evaluateAndReadResult(ctx, client, frame.id);
  } finally {
    await client?.detachAndClose(attachRequested);
    restoreHeartbeat();
  }
}

export async function executeIosEval(
  app: ConnectedApp,
  target: EvalTarget,
  params: { code: string; thread: EvalThread },
  control: EvalControl,
  host: IosDebuggerHost,
): Promise<EvalValue> {
  const { signal, isCurrentApp } = control;
  const session = createEvalSession(app, target, control);
  const { bound, sessionSignal } = session;
  let lldbDap: string;
  try {
    lldbDap = await resolveLldbDap(host.lldbDapPath, sessionSignal);
  } catch (err) {
    checkPreSendAbort(app, signal, bound, "Session closed while resolving debugger");
    throw err;
  }
  checkPreSendAbort(app, signal, bound, "Session closed while resolving debugger");

  // Parse once upfront so syntax errors fail before touching the target process.
  const parsedSnippet = parseSwiftSnippet(params.code);
  const resolved = await resolvePinnedTarget("ios", session);

  try {
    if (!isCurrentApp() || app.connection.isClosed) {
      throw sessionClosedError(bound, "App changed before debugger attach");
    }
    requireForeground(app);

    const ctx: IosEvalContext = {
      ...session,
      snippet: parsedSnippet,
      options: { ...resolved, thread: params.thread },
    };
    const result = await evaluateWithDebugger(ctx, host, lldbDap);
    if (result) return result;
    return await requestNativeEval(session, {
      method: SdkMethod.RUNTIME_EXECUTE,
      params: { pinId: resolved.pinId },
    });
  } finally {
    await resolved.release();
  }
}
