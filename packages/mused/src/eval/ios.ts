import {
  type EvalParams,
  type EvalValue,
  IOS_EVAL_WORKER_THREAD_NAME,
  type IosEvalReleaseParams,
  type IosEvalResolveParams,
  isEvalValue,
  isIosEvalReleaseResult,
  isIosEvalResolveResult,
  SdkMethod,
} from "@mimichunterz/mobileuse-protocol";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";
import { type ConnectedApp, requireForeground } from "../session/registry.ts";
import { DapFailureError, type DapStackFrame, LldbDapClient, resolveLldbDap } from "./lldb-dap.ts";
import { formatSwiftSnippet, parseSwiftSnippet } from "./swift.ts";

const MEMORY_CHUNK_BYTES = 256 * 1024;
const RELEASE_TIMEOUT_MS = 2000;

const MOBILEUSE_SDK_SOURCE_RE =
  /\/(?:Sources\/MobileUse(?:Core|Protocol|UIKit|Runtime)?|MobileUseSources|mobileuse_flutter\/Sources)\//;

const SWIFT_COMPILE_ERROR_RE =
  /(?:^|\n)\s*(?:<EXPR>:\d+:\d+:\s*)?error:|(?:^|\b)(?:cannot find|cannot convert|cannot assign|cannot call|unresolved|use of undeclared|expected\s|type of expression|no exact matches|value of type|missing argument|extra argument|no such module|ambiguous use of|invalid redeclaration|consecutive statements|unterminated string literal|expression failed to parse)/i;

export interface IosEvalControl {
  deadline: number;
  signal: AbortSignal;
  timeoutError: RpcProtocolError;
  isCurrentApp: () => boolean;
  suspendHeartbeat: () => () => void;
  onSent: () => void;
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
    frames.find((f) => f.name?.includes(".$main(") || f.name === "main") ??
    frames.find((f) => isSwiftSource(f)) ??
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
    if (SWIFT_COMPILE_ERROR_RE.test(msg)) {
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

export async function executeIosEval(
  app: ConnectedApp,
  target: IosEvalResolveParams["target"],
  params: Pick<EvalParams, "code" | "thread">,
  control: IosEvalControl,
): Promise<EvalValue> {
  const { deadline, signal, timeoutError, isCurrentApp, suspendHeartbeat, onSent, lldbDapPath } =
    control;
  const bound = target.kind !== "unbound";

  requireForeground(app);
  const lldbDap = await resolveLldbDap(lldbDapPath);
  signal.throwIfAborted();

  // Parse once upfront so syntax errors fail before touching the target process.
  const parsedSnippet = parseSwiftSnippet(params.code);

  const resolveSignal = AbortSignal.any([signal, app.connection.closedSignal]);
  const remainingBeforeResolve = deadline - Date.now();
  if (remainingBeforeResolve <= 0) throw timeoutError;

  let resolvedRaw: unknown;
  try {
    resolvedRaw = await app.connection.request(
      SdkMethod.RUNTIME_RESOLVE,
      { target } satisfies IosEvalResolveParams,
      {
        timeoutMs: remainingBeforeResolve,
        signal: resolveSignal,
      },
    );
  } catch (err) {
    signal.throwIfAborted();
    if (app.connection.isClosed) {
      throw new RpcProtocolError(
        bound ? "STALE_REF" : "DISCONNECTED",
        "Session closed during target resolution",
      );
    }
    throw err;
  }

  if (!isIosEvalResolveResult(bound, resolvedRaw)) {
    throw new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid SDK eval resolve result");
  }
  const resolved = resolvedRaw;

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
      throw new RpcProtocolError(
        bound ? "STALE_REF" : "DISCONNECTED",
        "App changed before debugger attach",
      );
    }
    requireForeground(app);

    restoreHeartbeat = suspendHeartbeat();
    const client = new LldbDapClient(lldbDap);
    dap = client;

    const preSendSignal = AbortSignal.any([signal, app.connection.closedSignal]);
    const checkPreSendAbort = () => {
      signal.throwIfAborted();
      if (app.connection.isClosed) {
        throw new RpcProtocolError(
          bound ? "STALE_REF" : "DISCONNECTED",
          "Session closed before evaluation started",
        );
      }
    };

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
        preSendSignal,
      );

      const initializedWait = client.waitForEvent("initialized", preSendSignal);
      const stoppedWait = client.waitForEvent("stopped", preSendSignal);
      // Prevent unhandled rejection if attach fails before initialized/stopped resolve.
      initializedWait.catch(() => {});
      stoppedWait.catch(() => {});

      attachRequested = true;
      const attachPromise = client.request(
        "attach",
        { pid: app.pid, stopOnEntry: true },
        preSendSignal,
      );
      const configDonePromise = initializedWait.then(() =>
        client.request("configurationDone", {}, preSendSignal),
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
      const threadsBody = await client.request("threads", {}, preSendSignal);
      const threads = Array.isArray(threadsBody.threads)
        ? (threadsBody.threads as Array<{ id: number; name?: string }>)
        : [];
      const targetThread =
        params.thread === "worker"
          ? threads.find((t) => t.name === IOS_EVAL_WORKER_THREAD_NAME)
          : (threads.find((t) => t.name === "com.apple.main-thread" || t.name === "main") ??
            threads[0]);
      if (!targetThread) {
        throw new RpcProtocolError(
          "INTERNAL",
          params.thread === "worker" ? "Eval worker thread unavailable" : "Main thread unavailable",
        );
      }
      const stackBody = await client.request(
        "stackTrace",
        { threadId: targetThread.id, startFrame: 0, levels: params.thread === "worker" ? 32 : 64 },
        preSendSignal,
      );
      const frames = Array.isArray(stackBody.stackFrames)
        ? (stackBody.stackFrames as DapStackFrame[])
        : [];
      frame = selectTargetFrame(frames, params.thread);
    } catch (err) {
      checkPreSendAbort();
      throw err;
    }

    if (deadline - Date.now() <= 0) throw timeoutError;
    checkPreSendAbort();

    const evalSignal = AbortSignal.any([signal, app.connection.closedSignal]);
    let evalBody: Record<string, unknown>;
    try {
      evalBody = await client.request(
        "evaluate",
        { expression, frameId: frame.id, context: "watch" },
        evalSignal,
        onSent,
      );
    } catch (err) {
      signal.throwIfAborted();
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

    let rawBytes: Buffer;
    try {
      rawBytes = await readAllMemory(client, match[2], Number(match[3]), evalSignal);
    } catch (err) {
      signal.throwIfAborted();
      if (app.connection.isClosed) {
        throw new RpcProtocolError("DISCONNECTED", "Session closed while reading eval result");
      }
      throw err;
    }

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
    if (dap) {
      await dap.detachAndClose(attachRequested);
    }
    restoreHeartbeat?.();
    if (resolved.pinId && !app.connection.isClosed) {
      const releaseReq: IosEvalReleaseParams = { pinId: resolved.pinId };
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
  }
}
