import { type ChildProcessByStdio, execFile, spawn } from "node:child_process";
import { addAbortListener } from "node:events";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { RpcProtocolError } from "@mimichunterz/mobileuse-rpc";

const execFileAsync = promisify(execFile);
const DETACH_GRACE_MS = 1500;
const KILL_GRACE_MS = 500;

let cachedLldbDap: Promise<string> | undefined;

function waitWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const cleanup = addAbortListener(signal, () => reject(signal.reason));
    promise.then(
      (value) => {
        cleanup[Symbol.dispose]();
        resolve(value);
      },
      (err) => {
        cleanup[Symbol.dispose]();
        reject(err);
      },
    );
  });
}

export async function resolveLldbDap(
  overridePath: string | undefined,
  signal: AbortSignal,
): Promise<string> {
  signal.throwIfAborted();
  const explicit = overridePath?.trim();
  if (explicit) return explicit;
  if (process.platform !== "darwin") {
    throw new RpcProtocolError("UNSUPPORTED", "iOS eval requires macOS with Xcode lldb-dap");
  }
  cachedLldbDap ??= execFileAsync("xcrun", ["--find", "lldb-dap"], {
    encoding: "utf8",
    timeout: 5000,
  })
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
  return waitWithAbort(cachedLldbDap, signal);
}

type DapMessage =
  | { type: "request"; command: string }
  | { type: "event"; event: string; body?: Record<string, unknown> }
  | {
      type: "response";
      request_seq: number;
      command: string;
      success: boolean;
      message?: string;
      body?: Record<string, unknown>;
    };

function isDapObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function isDapMessage(value: unknown): value is DapMessage {
  if (!isDapObject(value)) return false;
  const { type, seq, command, event, body, request_seq, success, message } = value;
  // lldb-dap emits seq 0. Responses correlate through the client's request_seq.
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return false;
  if (type === "request") return typeof command === "string" && command.length > 0;
  if (body !== undefined && !isDapObject(body)) return false;
  if (type === "event") return typeof event === "string" && event.length > 0;
  if (body && (success ? "error" in body : "result" in body)) return false;
  return (
    type === "response" &&
    typeof command === "string" &&
    command.length > 0 &&
    typeof request_seq === "number" &&
    Number.isSafeInteger(request_seq) &&
    request_seq > 0 &&
    typeof success === "boolean" &&
    (message === undefined || typeof message === "string")
  );
}

interface DapEntry {
  id: number;
  name?: string;
}

export interface DapStackFrame extends DapEntry {
  line?: number;
  moduleId?: string | number;
  source?: { name?: string; path?: string };
}

export function isDapEntry(value: unknown): value is DapEntry {
  return (
    !!value &&
    typeof value === "object" &&
    "id" in value &&
    Number.isSafeInteger(value.id) &&
    (!("name" in value) || typeof value.name === "string")
  );
}

export function isDapStackFrame(value: unknown): value is DapStackFrame {
  if (!isDapEntry(value)) return false;
  if ("line" in value && !Number.isSafeInteger(value.line)) return false;
  if (
    "moduleId" in value &&
    typeof value.moduleId !== "string" &&
    !Number.isSafeInteger(value.moduleId)
  )
    return false;
  if (!("source" in value)) return true;
  const { source } = value;
  return (
    !!source &&
    typeof source === "object" &&
    !Array.isArray(source) &&
    (!("path" in source) || typeof source.path === "string") &&
    (!("name" in source) || typeof source.name === "string")
  );
}

export class DapFailureError extends Error {
  public readonly command: string;

  constructor(command: string, message: string) {
    super(message);
    this.name = "DapFailureError";
    this.command = command;
  }
}

interface EventWaiter {
  resolve: (body: Record<string, unknown>) => void;
  reject: (err: Error) => void;
}

export class LldbDapClient {
  private readonly child: ChildProcessByStdio<Writable, Readable, Readable>;
  private readonly pending = new Map<
    number,
    {
      command: string;
      resolve: (body: Record<string, unknown>) => void;
      reject: (err: Error) => void;
    }
  >();
  private readonly eventWaiters = new Map<string, EventWaiter[]>();
  private readonly seenEvents = new Map<string, Record<string, unknown>>();
  private readonly closedPromise: Promise<void>;
  private buffer: Buffer = Buffer.alloc(0);
  private stderrChunks: string[] = [];
  private nextSeq = 1;
  private closed = false;
  private exited = false;
  private closeError?: Error;
  private terminatedError?: Error;

  constructor(binaryPath: string) {
    this.child = spawn(binaryPath, [], { stdio: ["pipe", "pipe", "pipe"] });
    // Prevent asynchronous EPIPE errors from becoming uncaught exceptions if lldb-dap exits early.
    this.child.stdin.on("error", (err) => {
      const disconnect = new RpcProtocolError(
        "DISCONNECTED",
        `lldb-dap stdin error: ${err.message}`,
      );
      this.closeError ??= disconnect;
      this.closed = true;
      this.failAll(disconnect);
    });
    this.child.stdout.on("data", (chunk: Buffer) => this.onStdout(chunk));
    this.child.stderr.on("data", (chunk: Buffer) => {
      if (!this.exited) {
        this.stderrChunks.push(chunk.toString("utf8"));
      }
    });
    this.closedPromise = new Promise<void>((resolve) => {
      const finish = (err?: Error) => {
        if (this.exited) return;
        this.exited = true;
        this.closed = true;
        this.buffer = Buffer.alloc(0);
        const stderr = this.stderrChunks.join("").trim();
        this.stderrChunks = [];
        const reason =
          err ??
          this.closeError ??
          new RpcProtocolError("DISCONNECTED", stderr || "lldb-dap terminated unexpectedly");
        this.closeError = reason;
        this.failAll(reason);
        resolve();
      };
      this.child.once("error", (err) =>
        finish(new RpcProtocolError("INTERNAL", `Failed to run lldb-dap: ${err.message}`)),
      );
      this.child.once("close", () => finish());
    });
  }

  private abortProtocol(error: Error): void {
    this.closed = true;
    this.closeError ??= error;
    this.buffer = Buffer.alloc(0);
    this.child.stdin.destroy();
    this.failAll(error);
  }

  private onStdout(chunk: Buffer): void {
    if (this.closed) return;
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    while (!this.closed) {
      const headerEnd = this.buffer.indexOf("\r\n\r\n");
      if (headerEnd < 0) return;
      const header = this.buffer.subarray(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(header);
      if (!match?.[1]) {
        this.abortProtocol(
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

      let msg: unknown;
      try {
        msg = JSON.parse(raw);
      } catch {
        this.abortProtocol(
          new RpcProtocolError("PROTOCOL_MISMATCH", "Malformed DAP JSON from lldb-dap"),
        );
        return;
      }
      if (!isDapMessage(msg)) {
        this.abortProtocol(
          new RpcProtocolError("PROTOCOL_MISMATCH", "Invalid DAP message from lldb-dap"),
        );
        return;
      }
      this.handleMessage(msg);
    }
  }

  private failAll(error: Error): void {
    for (const req of this.pending.values()) req.reject(error);
    this.pending.clear();
    for (const waiters of this.eventWaiters.values()) {
      for (const waiter of waiters) waiter.reject(error);
    }
    this.eventWaiters.clear();
  }

  private handleMessage(msg: DapMessage): void {
    if (msg.type === "response") {
      const entry = this.pending.get(msg.request_seq);
      if (!entry) return; // A cancelled request can still receive a response.
      if (entry.command !== msg.command) {
        this.abortProtocol(
          new RpcProtocolError("PROTOCOL_MISMATCH", "Mismatched DAP response command"),
        );
        return;
      }
      this.pending.delete(msg.request_seq);
      if (msg.success) {
        entry.resolve(msg.body ?? {});
      } else {
        const { error } = msg.body ?? {};
        const format =
          error &&
          typeof error === "object" &&
          "format" in error &&
          typeof error.format === "string"
            ? error.format
            : undefined;
        const detail = msg.message || format || `${entry.command} failed`;
        entry.reject(new DapFailureError(entry.command, detail));
      }
      return;
    }

    if (msg.type === "event") {
      const body = msg.body ?? {};
      const waiters = this.eventWaiters.get(msg.event);
      if (waiters) {
        this.eventWaiters.delete(msg.event);
        for (const waiter of waiters) waiter.resolve(body);
      } else {
        this.seenEvents.set(msg.event, body);
      }
      if (msg.event === "terminated" || msg.event === "exited") {
        const disconnect = new RpcProtocolError(
          "DISCONNECTED",
          "Target process exited during debugger session",
        );
        this.terminatedError ??= disconnect;
        this.failAll(disconnect);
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
    if (this.closed) {
      return Promise.reject(
        this.closeError ?? new RpcProtocolError("DISCONNECTED", "lldb-dap is closed"),
      );
    }
    if (this.terminatedError && event !== "terminated" && event !== "exited") {
      return Promise.reject(this.terminatedError);
    }
    return new Promise((resolve, reject) => {
      let settled = false;
      const waiter: EventWaiter = {
        resolve: (body) => {
          if (settled) return;
          settled = true;
          cleanup[Symbol.dispose]();
          resolve(body);
        },
        reject: (err) => {
          if (settled) return;
          settled = true;
          cleanup[Symbol.dispose]();
          reject(err);
        },
      };
      const cleanup = addAbortListener(signal, () => {
        if (settled) return;
        settled = true;
        const list = this.eventWaiters.get(event);
        if (list) {
          const idx = list.indexOf(waiter);
          if (idx >= 0) list.splice(idx, 1);
          if (list.length === 0) this.eventWaiters.delete(event);
        }
        reject(signal.reason);
      });
      const list = this.eventWaiters.get(event) ?? [];
      list.push(waiter);
      this.eventWaiters.set(event, list);
    });
  }

  request(
    command: string,
    args: Record<string, unknown>,
    signal: AbortSignal,
    onWrite?: () => void,
  ): Promise<Record<string, unknown>> {
    signal.throwIfAborted();
    if (this.closed || !this.child.stdin.writable) {
      return Promise.reject(
        this.closeError ?? new RpcProtocolError("DISCONNECTED", "lldb-dap stdin is closed"),
      );
    }
    if (this.terminatedError && command !== "disconnect") {
      return Promise.reject(this.terminatedError);
    }
    const seq = this.nextSeq++;
    const payload = JSON.stringify({ seq, type: "request", command, arguments: args });
    const packet = `Content-Length: ${Buffer.byteLength(payload, "utf8")}\r\n\r\n${payload}`;

    return new Promise((resolve, reject) => {
      const cleanup = addAbortListener(signal, () => {
        if (this.pending.delete(seq)) {
          reject(signal.reason);
        }
      });
      this.pending.set(seq, {
        command,
        resolve: (body) => {
          cleanup[Symbol.dispose]();
          resolve(body);
        },
        reject: (err) => {
          cleanup[Symbol.dispose]();
          reject(err);
        },
      });
      onWrite?.();
      this.child.stdin.write(packet, (err) => {
        if (err && this.pending.delete(seq)) {
          cleanup[Symbol.dispose]();
          reject(
            new RpcProtocolError("DISCONNECTED", `Failed writing DAP request: ${err.message}`),
          );
        }
      });
    });
  }

  private async waitForClose(timeoutMs: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        this.closedPromise,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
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
      await this.waitForClose(KILL_GRACE_MS);
    }
    if (!this.exited) {
      this.child.kill("SIGTERM");
      await this.waitForClose(KILL_GRACE_MS);
    }
    if (!this.exited) {
      this.child.kill("SIGKILL");
      await this.closedPromise;
    }
  }
}
