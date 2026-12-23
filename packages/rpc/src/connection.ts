import { randomUUID } from "node:crypto";
import type { Duplex } from "node:stream";
import {
  classifyRpcMessage,
  isRpcMessage,
  type JsonValue,
  MAX_FRAME_BYTES,
  type RpcCancel,
  type RpcErrorResponse,
  type RpcEvent,
  type RpcMessage,
  type RpcRequest,
  type RpcSuccessResponse,
  SdkMethod,
  stringifyJson,
} from "@mimichunterz/mobileuse-protocol";
import {
  asError,
  FrameTooLargeError,
  InvalidJsonFrameError,
  InvalidRpcMessageError,
  RpcCancelledError,
  RpcProtocolError,
  RpcRemoteError,
} from "./errors.ts";
import { decodeFrameText, encodeFrame, FrameDecoder } from "./framing.ts";

function reportObserverError(error: unknown): void {
  console.error("RPC observer failed", error);
}

// Node timers above the signed 32-bit limit fire after 1 ms.
export const MAX_RPC_TIMEOUT_MS = 0x7fff_ffff;

function validateTimeoutMs(value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > MAX_RPC_TIMEOUT_MS) {
    throw new RangeError(`RPC timeout must be an integer between 0 and ${MAX_RPC_TIMEOUT_MS} ms`);
  }
}

function validateMethod(method: string): void {
  if (typeof method !== "string" || !method)
    throw new TypeError("RPC method must be a nonempty string");
}

// Start observers synchronously. A failure cannot undo a write or a close.
function notify(observer: () => void | Promise<void>): void {
  try {
    const result = observer();
    if (result !== undefined) void Promise.resolve(result).catch(reportObserverError);
  } catch (error) {
    reportObserverError(error);
  }
}

export interface HeartbeatOptions {
  /** Interval between outgoing ping events. */
  intervalMs: number;
  /** Maximum time to wait for a pong before closing the connection. */
  timeoutMs: number;
}

export interface RpcConnectionOptions {
  maxFrameBytes?: number;
  defaultTimeoutMs?: number;
  heartbeat?: HeartbeatOptions;
  onProtocolError?: (error: Error) => void | Promise<void>;
  onClose?: (reason?: Error) => void | Promise<void>;
}

export interface RpcRequestOptions {
  /** Starts synchronously after write accepts the frame, before the peer acknowledges it. */
  onSent?: () => void | Promise<void>;
  /** Zero disables the timer and omits the wire timeout. */
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RpcReplyOptions {
  /** True only for a full, flushed reply that was still current at completion. */
  onFinish?: (sent: boolean) => void | Promise<void>;
  onFrameTooLarge?: () => JsonValue;
}

export type RpcRequestHandler = (
  request: RpcRequest,
  signal: AbortSignal,
  reply: RpcReplyOptions,
) => Promise<JsonValue> | JsonValue;

export type RpcEventListener = (event: RpcEvent) => void | Promise<void>;

interface PendingOutbound {
  resolve: (value: JsonValue) => void;
  reject: (reason: Error) => void;
  timer?: ReturnType<typeof setTimeout>;
  cleanupSignal?: () => void;
}

export class RpcConnection {
  private readonly stream: Duplex;
  private readonly decoder: FrameDecoder;
  private readonly maxFrameBytes: number;
  private readonly defaultTimeoutMs: number;
  private readonly onProtocolError: RpcConnectionOptions["onProtocolError"];
  private readonly onClose: RpcConnectionOptions["onClose"];

  private readonly pendingOutbound = new Map<string, PendingOutbound>();
  private readonly activeInbound = new Map<string, AbortController>();
  private readonly eventListeners = new Set<RpcEventListener>();
  private requestHandler?: RpcRequestHandler;

  private readonly disconnect = new AbortController();
  public readonly closedSignal: AbortSignal = this.disconnect.signal;
  private heartbeatInterval: ReturnType<typeof setInterval> | undefined;
  private heartbeatTimeout: ReturnType<typeof setTimeout> | undefined;

  constructor(stream: Duplex, options: RpcConnectionOptions = {}) {
    this.stream = stream;
    this.maxFrameBytes = options.maxFrameBytes ?? MAX_FRAME_BYTES;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    validateTimeoutMs(this.defaultTimeoutMs);
    this.decoder = new FrameDecoder(this.maxFrameBytes);
    this.onProtocolError = options.onProtocolError;
    this.onClose = options.onClose;
    if (options.heartbeat) this.setHeartbeat(options.heartbeat);

    this.stream.on("data", this.handleData);
    this.stream.on("end", this.handleStreamEnd);
    this.stream.on("close", this.handleStreamClose);
    this.stream.on("error", this.handleStreamError);
  }

  public get isClosed(): boolean {
    return this.closedSignal.aborted;
  }

  public onRequest(handler: RpcRequestHandler): void {
    this.requestHandler = handler;
  }

  public onEvent(listener: RpcEventListener): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  public async request(
    method: string,
    params?: Record<string, JsonValue>,
    options: RpcRequestOptions = {},
  ): Promise<JsonValue> {
    return this.startRequest(method, params, options).response;
  }

  public startRequest(
    method: string,
    params?: Record<string, JsonValue>,
    options: RpcRequestOptions = {},
  ): { requestId: string; response: Promise<JsonValue> } {
    if (this.isClosed) throw new RpcProtocolError("DISCONNECTED", "RPC connection is closed");

    const { signal, onSent, timeoutMs = this.defaultTimeoutMs } = options;
    validateMethod(method);
    validateTimeoutMs(timeoutMs);
    const id = randomUUID();
    if (signal?.aborted) throw new RpcCancelledError(id);
    const message: RpcRequest = {
      id,
      method,
      ...(params !== undefined ? { params } : {}),
      ...(timeoutMs > 0 ? { timeoutMs } : {}),
    };

    // A params getter can abort, close or throw while JSON is being encoded.
    const frame = this.encodeMessage(message);
    if (this.isClosed) throw new RpcProtocolError("DISCONNECTED", "RPC connection is closed");
    if (signal?.aborted) throw new RpcCancelledError(id);

    const { promise: response, resolve, reject } = Promise.withResolvers<JsonValue>();
    const entry: PendingOutbound = { resolve, reject };
    if (signal) {
      const onAbort = () => {
        // A signal composed with closedSignal fires inside shutdown, which owns the rejection.
        if (!this.isClosed) this.cancelPending(id, new RpcCancelledError(id));
      };
      signal.addEventListener("abort", onAbort, { once: true });
      entry.cleanupSignal = () => signal.removeEventListener("abort", onAbort);
    }

    if (timeoutMs > 0) {
      entry.timer = setTimeout(() => {
        this.cancelPending(
          id,
          new RpcProtocolError("TIMEOUT", `RPC request ${method} timed out after ${timeoutMs}ms`),
        );
      }, timeoutMs);
    }

    // A Duplex may synchronously deliver a response or close during write.
    this.pendingOutbound.set(id, entry);
    try {
      this.stream.write(frame);
    } catch (err) {
      if (this.takePending(id)) throw err;
      // Another path already settled the response. Keep that first outcome.
      return { requestId: id, response };
    }
    if (onSent) notify(() => onSent.call(options));
    return { requestId: id, response };
  }

  public sendEvent(method: string, params?: Record<string, JsonValue>): void {
    if (this.isClosed) {
      return;
    }
    validateMethod(method);
    const event: RpcEvent = {
      method,
      ...(params !== undefined ? { params } : {}),
    };
    this.sendRaw(event);
  }

  public sendCancel(id: string): void {
    if (this.isClosed) {
      return;
    }
    if (typeof id !== "string" || !id) throw new TypeError("RPC id must be a nonempty string");
    const cancel: RpcCancel = { id };
    this.sendRaw(cancel);
  }

  public close(reason?: Error): void {
    this.shutdown(reason);
  }

  private shutdown(reason?: Error, reportFailure?: () => void | Promise<void>): void {
    if (this.isClosed) {
      return;
    }
    const disconnectErr =
      reason instanceof RpcProtocolError
        ? reason
        : new RpcProtocolError(
            "DISCONNECTED",
            reason?.message ?? "RPC connection closed",
            undefined,
            {
              cause: reason,
            },
          );
    this.disconnect.abort(disconnectErr);

    this.setHeartbeat(undefined);

    this.stream.off("data", this.handleData);
    this.stream.off("end", this.handleStreamEnd);
    this.stream.off("close", this.handleStreamClose);
    this.stream.off("error", this.handleStreamError);

    for (const id of this.pendingOutbound.keys()) {
      this.takePending(id)?.reject(disconnectErr);
    }

    for (const [id, controller] of this.activeInbound) {
      this.activeInbound.delete(id);
      controller.abort();
    }

    if (!this.stream.destroyed) {
      this.stream.destroy();
    }

    if (reportFailure) notify(reportFailure);
    notify(() => this.onClose?.(reason));
  }

  private encodeMessage(message: RpcMessage): Buffer {
    return encodeFrame(stringifyJson(message, false), this.maxFrameBytes);
  }

  private sendRaw(message: RpcMessage, written?: (error?: Error | null) => void): void {
    const frame = this.encodeMessage(message);
    if (!this.isClosed) this.stream.write(frame, written);
  }

  public setHeartbeat(opts: HeartbeatOptions | undefined): void {
    if (opts) {
      validateTimeoutMs(opts.intervalMs);
      validateTimeoutMs(opts.timeoutMs);
      if (opts.intervalMs === 0 || opts.timeoutMs === 0) {
        throw new RangeError("Heartbeat intervalMs and timeoutMs must be positive");
      }
    }

    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = undefined;
    }

    if (!opts || this.isClosed) return;
    const { intervalMs, timeoutMs } = opts;
    this.heartbeatInterval = setInterval(() => {
      if (this.isClosed) {
        return;
      }
      if (this.heartbeatTimeout) {
        // Previous ping still unacknowledged
        return;
      }
      this.heartbeatTimeout = setTimeout(() => {
        this.heartbeatTimeout = undefined;
        this.close(
          new RpcProtocolError("DISCONNECTED", `Heartbeat pong not received within ${timeoutMs}ms`),
        );
      }, timeoutMs);
      this.sendHeartbeat(SdkMethod.PING, Date.now());
    }, intervalMs);
  }

  private sendHeartbeat(method: typeof SdkMethod.PING | typeof SdkMethod.PONG, ts: number): void {
    try {
      this.sendEvent(method, { ts });
    } catch (error) {
      this.close(asError(error));
    }
  }

  private failProtocol(error: Error): void {
    this.shutdown(error, () => this.onProtocolError?.(error));
  }

  private readonly handleData = (chunk: Buffer | Uint8Array): void => {
    let frames: Buffer[];
    try {
      frames = this.decoder.push(chunk);
    } catch (err) {
      this.failProtocol(asError(err));
      return;
    }

    for (const payload of frames) {
      if (this.isClosed) return;
      let parsed: unknown;
      try {
        parsed = JSON.parse(decodeFrameText(payload));
        if (!isRpcMessage(parsed)) throw new InvalidRpcMessageError();
      } catch (err) {
        this.failProtocol(
          err instanceof SyntaxError ? new InvalidJsonFrameError(err) : asError(err),
        );
        return;
      }

      this.dispatchMessage(parsed);
    }
  };

  private dispatchMessage(message: RpcMessage): void {
    const classified = classifyRpcMessage(message);

    switch (classified.kind) {
      case "request":
        void this.handleInboundRequest(classified.value).catch((error: unknown) => {
          this.close(asError(error));
        });
        break;
      case "successResponse":
        this.handleSuccessResponse(classified.value);
        break;
      case "errorResponse":
        this.handleErrorResponse(classified.value);
        break;
      case "cancel":
        this.handleCancel(classified.value);
        break;
      case "event":
        this.handleEvent(classified.value);
        break;
      default:
        classified satisfies never;
    }
  }

  private async handleInboundRequest(req: RpcRequest): Promise<void> {
    if (this.activeInbound.has(req.id)) {
      this.failProtocol(new RpcProtocolError("PROTOCOL_MISMATCH", "Duplicate active request ID"));
      return;
    }

    if (!this.requestHandler) {
      this.sendErrorResponse(req.id, "UNSUPPORTED", `No handler for method ${req.method}`);
      return;
    }

    const controller = new AbortController();
    this.activeInbound.set(req.id, controller);
    const reply: RpcReplyOptions = {};
    let onWriteAbort: (() => void) | undefined;
    let sent = false;
    try {
      const result = await this.requestHandler(req, controller.signal, reply);
      if (this.isClosed || controller.signal.aborted) {
        return;
      }
      const response: RpcSuccessResponse = { id: req.id, result };
      try {
        if (!reply.onFinish) return this.sendRaw(response);
        const written = await new Promise<boolean>((resolve) => {
          onWriteAbort = () => resolve(false);
          controller.signal.addEventListener("abort", onWriteAbort, { once: true });
          this.sendRaw(response, (error) => resolve(!error));
        });
        sent = written && !this.isClosed && !controller.signal.aborted;
      } catch (error) {
        if (!(error instanceof FrameTooLargeError) || !reply.onFrameTooLarge) throw error;
        this.sendRaw({ id: req.id, result: reply.onFrameTooLarge() });
        return;
      }
    } catch (err) {
      if (this.isClosed || controller.signal.aborted) {
        return;
      }
      if (err instanceof RpcProtocolError) {
        this.sendErrorResponse(req.id, err.code, err.message, err.data);
      } else {
        this.sendErrorResponse(req.id, "INTERNAL", asError(err).message);
      }
    } finally {
      if (onWriteAbort) controller.signal.removeEventListener("abort", onWriteAbort);
      if (this.activeInbound.get(req.id) === controller) this.activeInbound.delete(req.id);
      notify(() => reply.onFinish?.(sent));
    }
  }

  private sendErrorResponse(
    id: string,
    code: RpcErrorResponse["error"]["code"],
    message: string,
    data?: Record<string, JsonValue>,
  ): void {
    if (this.isClosed) {
      return;
    }
    const response: RpcErrorResponse = {
      id,
      error: {
        code,
        message,
        ...(data !== undefined ? { data } : {}),
      },
    };
    try {
      this.sendRaw(response);
    } catch (error) {
      if (error instanceof FrameTooLargeError) {
        try {
          this.sendRaw({ id, error: { ...response.error, message: error.message } });
          return;
        } catch (failure) {
          this.close(asError(failure));
          return;
        }
      }
      this.close(asError(error));
    }
  }

  private cancelPending(id: string, reason: Error): void {
    const pending = this.takePending(id);
    if (!pending) return;
    pending.reject(reason);
    try {
      this.sendCancel(id);
    } catch (error) {
      this.close(asError(error));
    }
  }

  private takePending(id: string): PendingOutbound | undefined {
    const pending = this.pendingOutbound.get(id);
    if (!pending) return;
    this.pendingOutbound.delete(id);
    if (pending.timer) clearTimeout(pending.timer);
    pending.cleanupSignal?.();
    return pending;
  }

  private handleSuccessResponse(res: RpcSuccessResponse): void {
    this.takePending(res.id)?.resolve(res.result);
  }

  private handleErrorResponse(res: RpcErrorResponse): void {
    this.takePending(res.id)?.reject(
      new RpcRemoteError(res.error.code, res.error.message, res.error.data),
    );
  }

  private handleCancel(cancel: RpcCancel): void {
    const controller = this.activeInbound.get(cancel.id);
    if (controller) {
      this.activeInbound.delete(cancel.id);
      controller.abort();
    }
  }

  private handleEvent(event: RpcEvent): void {
    if (event.method === SdkMethod.PING) {
      const { ts } = event.params ?? {};
      this.sendHeartbeat(SdkMethod.PONG, typeof ts === "number" ? ts : Date.now());
      return;
    }
    if (event.method === SdkMethod.PONG) {
      if (this.heartbeatTimeout) {
        clearTimeout(this.heartbeatTimeout);
        this.heartbeatTimeout = undefined;
      }
      return;
    }
    for (const listener of this.eventListeners) {
      if (this.isClosed) return;
      notify(() => listener(event));
    }
  }

  private readonly handleStreamEnd = (): void => {
    this.close();
  };

  private readonly handleStreamClose = (): void => {
    this.close();
  };

  private readonly handleStreamError = (err: Error): void => {
    this.close(err);
  };
}
