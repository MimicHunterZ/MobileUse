import {
  type EvalParams,
  type EvalTarget,
  type EvalValue,
  IOS_EVAL_WORKER_THREAD_NAME,
  type IosEvalReleaseParams,
  type IosEvalResolveParams,
  type IosEvalResolveResult,
  isEvalValue,
  isIosEvalReleaseResult,
  isIosEvalResolveResult,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError, RpcRemoteError } from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, requireForeground } from "../session/registry.ts";
import { type EvalControl, sessionClosedError, throwIfEvalSessionClosed } from "./control.ts";
import { DapFailureError, type DapStackFrame, LldbDapClient, resolveLldbDap } from "./lldb-dap.ts";
import { formatSwiftSnippet, parseSwiftSnippet } from "./swift.ts";

const MEMORY_CHUNK_BYTES = 256 * 1024;
const RELEASE_TIMEOUT_MS = 2000;

const MOBILEUSE_SDK_SOURCE_RE =
  /\/(?:Sources\/MobileUse(?:Core|Protocol|UIKit|Runtime)?|MobileUseSources|mobileuse_flutter\/Sources)\//;

const SWIFT_EXPR_ERROR_RE =
  /(?:^|\n)\s*(?:<EXPR>:\d+:\d+:\s*error:|error:\s*<EXPR>:\d+:\d+:|error:\s*expression failed to parse\b)/i;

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

export function selectTargetFrame(
  frames: DapStackFrame[],
  thread: EvalParams["thread"],
): DapStackFrame {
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
    frames.find(
      (f) =>
        isSwiftSource(f) &&
        hasValidLine(f) &&
        f.source?.path !== undefined &&
        !isMobileUseSdkSource(f.source.path),
    ) ??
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

function mapEvaluateFailure(err: unknown): never {
  if (err instanceof RpcProtocolError) throw err;
  if (err instanceof DapFailureError) {
    const msg = err.message;
    // Match explicit compiler diagnostics before runtime patterns because LLDB echoes source lines.
    if (SWIFT_EXPR_ERROR_RE.test(msg)) {
      throw new RpcProtocolError("COMPILE_ERROR", msg, { execution: "not_started" });
    }
    if (
      /Expression execution was interrupted|Execution was interrupted|process exited|signal SIG|EXC_[A-Z_]+/i.test(
        msg,
      )
    ) {
      throw new RpcProtocolError("EVAL_FAILED", msg, { execution: "failed" });
    }
    if (/timed out/i.test(msg)) {
      throw new RpcProtocolError("TIMEOUT", msg, { execution: "unknown" });
    }
    if (SWIFT_COMPILE_PHRASE_RE.test(msg)) {
      throw new RpcProtocolError("COMPILE_ERROR", msg, { execution: "not_started" });
    }
    throw new RpcProtocolError("INTERNAL", msg, { execution: "unknown" });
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

interface IosEvalContext {
  app: ConnectedApp;
  bound: boolean;
  control: EvalControl;
  sessionSignal: AbortSignal;
  checkPreSendAbort: (closedMessage: string) => void;
}

async function resolveEvalTarget(
  ctx: IosEvalContext,
  target: EvalTarget,
): Promise<IosEvalResolveResult> {
  const { app, bound, sessionSignal } = ctx;
  const { deadline, timeoutError, signal } = ctx.control;
  const remaining = deadline - Date.now();
  if (remaining <= 0) throw timeoutError;

  let resolvedRaw: unknown;
  try {
    resolvedRaw = await app.connection.request(
      SdkMethod.RUNTIME_RESOLVE,
      { target } satisfies IosEvalResolveParams,
      { timeoutMs: remaining, signal: sessionSignal },
    );
  } catch (err) {
    const wasClosed = app.connection.isClosed;
    if (bound && !(err instanceof RpcRemoteError) && !wasClosed) {
      // Close the session if an in-flight resolve was aborted so any minted pin cannot leak.
      app.connection.close();
    }
    signal.throwIfAborted();
    if (wasClosed) {
      throw sessionClosedError(bound, "Session closed during target resolution");
    }
    throw err;
  }

  if (!isIosEvalResolveResult(bound, resolvedRaw)) {
    if (bound && !app.connection.isClosed) {
      app.connection.close();
    }
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval resolve result");
  }
  return resolvedRaw;
}

async function attachDebugger(
  ctx: IosEvalContext,
  client: LldbDapClient,
  onAttachRequested: () => void,
): Promise<void> {
  const { app, bound, sessionSignal, checkPreSendAbort } = ctx;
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
    checkPreSendAbort("Session closed before evaluation started");
    mapAttachFailure(err, bound);
  }
}

async function selectThreadAndFrame(
  ctx: IosEvalContext,
  client: LldbDapClient,
  thread: EvalParams["thread"],
): Promise<DapStackFrame> {
  const { sessionSignal, checkPreSendAbort } = ctx;
  try {
    const threadsBody = await client.request("threads", {}, sessionSignal);
    const threads = Array.isArray(threadsBody.threads)
      ? (threadsBody.threads as Array<{ id: number; name?: string }>)
      : [];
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
    const stackBody = await client.request(
      "stackTrace",
      { threadId: targetThread.id, startFrame: 0 },
      sessionSignal,
    );
    const frames = Array.isArray(stackBody.stackFrames)
      ? (stackBody.stackFrames as DapStackFrame[])
      : [];
    return selectTargetFrame(frames, thread);
  } catch (err) {
    checkPreSendAbort("Session closed before evaluation started");
    throw err;
  }
}

async function evaluateAndReadResult(
  ctx: IosEvalContext,
  client: LldbDapClient,
  expression: string,
  frameId: number,
): Promise<EvalValue> {
  const { app, sessionSignal } = ctx;
  const { signal, onSent } = ctx.control;
  let evalBody: Record<string, unknown>;
  try {
    evalBody = await client.request(
      "evaluate",
      { expression, frameId, context: "watch" },
      sessionSignal,
      onSent,
    );
  } catch (err) {
    throwIfEvalSessionClosed(app, signal, "Session closed during evaluation");
    mapEvaluateFailure(err);
  }

  const summary = typeof evalBody.result === "string" ? evalBody.result : "";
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
}

async function releaseEvalPin(app: ConnectedApp, pinId: string | undefined): Promise<void> {
  if (!pinId || app.connection.isClosed) return;
  const releaseReq: IosEvalReleaseParams = { pinId };
  try {
    const res = await app.connection.request(SdkMethod.RUNTIME_RELEASE, releaseReq, {
      timeoutMs: RELEASE_TIMEOUT_MS,
    });
    if (!isIosEvalReleaseResult(res)) {
      app.connection.close();
    }
  } catch {
    // Close the session if pin release fails so strong references are not leaked.
    app.connection.close();
  }
}

export async function executeIosEval(
  app: ConnectedApp,
  target: EvalTarget,
  params: Pick<EvalParams, "code" | "thread">,
  control: EvalControl,
  host: IosDebuggerHost,
): Promise<EvalValue> {
  const { deadline, signal, timeoutError, isCurrentApp } = control;
  const { suspendHeartbeat, lldbDapPath } = host;
  const bound = target.kind !== "unbound";
  const sessionSignal = AbortSignal.any([signal, app.connection.closedSignal]);
  const checkPreSendAbort = (closedMessage: string) => {
    signal.throwIfAborted();
    if (app.connection.isClosed) {
      throw sessionClosedError(bound, closedMessage);
    }
  };
  const ctx: IosEvalContext = {
    app,
    bound,
    control,
    sessionSignal,
    checkPreSendAbort,
  };

  let lldbDap: string;
  try {
    lldbDap = await resolveLldbDap(lldbDapPath, sessionSignal);
  } catch (err) {
    checkPreSendAbort("Session closed while resolving debugger");
    throw err;
  }
  checkPreSendAbort("Session closed while resolving debugger");

  // Parse once upfront so syntax errors fail before touching the target process.
  const parsedSnippet = parseSwiftSnippet(params.code);
  const resolved = await resolveEvalTarget(ctx, target);

  let restoreHeartbeat: (() => void) | undefined;
  let dap: LldbDapClient | undefined;
  let attachRequested = false;

  try {
    const expression = formatSwiftSnippet(parsedSnippet, {
      session: resolved.session,
      bridgeModule: resolved.bridgeModule,
      address: resolved.address,
    });

    if (!isCurrentApp() || app.connection.isClosed) {
      throw sessionClosedError(bound, "App changed before debugger attach");
    }
    requireForeground(app);

    restoreHeartbeat = suspendHeartbeat();
    const client = new LldbDapClient(lldbDap);
    dap = client;

    await attachDebugger(ctx, client, () => {
      attachRequested = true;
    });
    const frame = await selectThreadAndFrame(ctx, client, params.thread);

    if (deadline - Date.now() <= 0) throw timeoutError;
    checkPreSendAbort("Session closed before evaluation started");

    return await evaluateAndReadResult(ctx, client, expression, frame.id);
  } finally {
    if (dap) {
      await dap.detachAndClose(attachRequested);
    }
    restoreHeartbeat?.();
    await releaseEvalPin(app, resolved.pinId);
  }
}
