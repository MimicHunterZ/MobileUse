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
  FrameTooLargeError,
  RpcCancelledError,
  RpcProtocolError,
  RpcRemoteError,
} from "./errors.ts";
import { encodeFrame, FrameDecoder } from "./framing.ts";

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
  onProtocolError?: (error: Error) => void;
  onClose?: (reason?: Error) => void;
}

export interface RpcRequestOptions {
  onSent?: () => void;
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface RpcReplyOptions {
  onFinish?: (sent: boolean) => void;
  onFrameTooLarge?: () => JsonValue;
}

export type RpcRequestHandler = (
  request: RpcRequest,
  signal: AbortSignal,
  reply: RpcReplyOptions,
) => Promise<JsonValue> | JsonValue;

export type RpcEventListener = (event: RpcEvent) => void;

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
    this.decoder = new FrameDecoder(this.maxFrameBytes);
    this.onProtocolError = options.onProtocolError;
    this.onClose = options.onClose;

    this.stream.on("data", this.handleData);
    this.stream.on("end", this.handleStreamEnd);
    this.stream.on("close", this.handleStreamClose);
    this.stream.on("error", this.handleStreamError);

    if (options.heartbeat) {
      this.setHeartbeat(options.heartbeat);
    }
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

  public async request<TResult extends JsonValue = JsonValue>(
    method: string,
    params?: Record<string, JsonValue>,
    options: RpcRequestOptions = {},
  ): Promise<TResult> {
    return this.startRequest<TResult>(method, params, options).response;
  }

  public startRequest<TResult extends JsonValue = JsonValue>(
    method: string,
    params?: Record<string, JsonValue>,
    options: RpcRequestOptions = {},
  ): { requestId: string; response: Promise<TResult> } {
    if (this.isClosed) throw new RpcProtocolError("DISCONNECTED", "RPC connection is closed");

    const id = randomUUID();
    if (options.signal?.aborted) throw new RpcCancelledError(id);
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    const message: RpcRequest = {
      id,
      method,
      ...(params !== undefined ? { params } : {}),
      ...(timeoutMs > 0 ? { timeoutMs } : {}),
    };

    const response = new Promise<TResult>((resolve, reject) => {
      const entry: PendingOutbound = {
        resolve: (value) => resolve(value as TResult),
        reject,
      };

      if (timeoutMs > 0) {
        entry.timer = setTimeout(() => {
          this.takePending(id);
          this.sendCancel(id);
          reject(
            new RpcProtocolError("TIMEOUT", `RPC request ${method} timed out after ${timeoutMs}ms`),
          );
        }, timeoutMs);
      }

      if (options.signal) {
        const onAbort = () => {
          if (!this.takePending(id)) return;
          this.sendCancel(id);
          reject(new RpcCancelledError(id));
        };
        options.signal.addEventListener("abort", onAbort, { once: true });
        entry.cleanupSignal = () => options.signal?.removeEventListener("abort", onAbort);
      }

      this.pendingOutbound.set(id, entry);
    });

    try {
      this.sendRaw(message);
      options.onSent?.();
      return { requestId: id, response };
    } catch (err) {
      this.takePending(id);
      throw err;
    }
  }

  public sendEvent(method: string, params?: Record<string, JsonValue>): void {
    if (this.isClosed) {
      return;
    }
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
    const cancel: RpcCancel = { id };
    this.sendRaw(cancel);
  }

  public close(reason?: Error): void {
    if (this.isClosed) {
      return;
    }
    const disconnectErr =
      reason instanceof RpcProtocolError
        ? reason
        : new RpcProtocolError("DISCONNECTED", reason?.message ?? "RPC connection closed");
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

    this.onClose?.(reason);
  }

  private sendRaw(message: RpcMessage, written?: (error?: Error | null) => void): void {
    const json = stringifyJson(message, false);
    const frame = encodeFrame(json, this.maxFrameBytes);
    this.stream.write(frame, written);
  }

  public setHeartbeat(opts: HeartbeatOptions | undefined): void {
    if (this.heartbeatInterval) {
      clearInterval(this.heartbeatInterval);
      this.heartbeatInterval = undefined;
    }
    if (this.heartbeatTimeout) {
      clearTimeout(this.heartbeatTimeout);
      this.heartbeatTimeout = undefined;
    }

    if (!opts || this.isClosed) return;
    this.heartbeatInterval = setInterval(() => {
      if (this.isClosed) {
        return;
      }
      if (this.heartbeatTimeout) {
        // Previous ping still unacknowledged
        return;
      }
      this.sendEvent(SdkMethod.PING, { ts: Date.now() });
      this.heartbeatTimeout = setTimeout(() => {
        this.heartbeatTimeout = undefined;
        this.close(
          new RpcProtocolError(
            "DISCONNECTED",
            `Heartbeat pong not received within ${opts.timeoutMs}ms`,
          ),
        );
      }, opts.timeoutMs);
    }, opts.intervalMs);
  }

  private readonly handleData = (chunk: Buffer | Uint8Array): void => {
    let frames: Buffer[];
    try {
      frames = this.decoder.push(chunk);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      this.onProtocolError?.(error);
      this.close(error);
      return;
    }

    for (const payload of frames) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload.toString("utf8"));
        if (!isRpcMessage(parsed))
          throw new Error("Received frame does not match RpcMessage schema");
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const error = new Error(
          err instanceof SyntaxError ? `Invalid JSON frame: ${message}` : message,
        );
        this.onProtocolError?.(error);
        this.close(error);
        return;
      }

      this.dispatchMessage(parsed);
    }
  };

  private dispatchMessage(message: RpcMessage): void {
    const classified = classifyRpcMessage(message);

    switch (classified.kind) {
      case "request":
        void this.handleInboundRequest(classified.value);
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
    }
  }

  private async handleInboundRequest(req: RpcRequest): Promise<void> {
    if (!this.requestHandler) {
      this.sendErrorResponse(req.id, "UNSUPPORTED", `No handler for method ${req.method}`);
      return;
    }

    const controller = new AbortController();
    this.activeInbound.set(req.id, controller);
    const reply: RpcReplyOptions = {};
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
          controller.signal.addEventListener("abort", () => resolve(false), { once: true });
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
        this.sendErrorResponse(
          req.id,
          "INTERNAL",
          err instanceof Error ? err.message : String(err),
        );
      }
    } finally {
      this.activeInbound.delete(req.id);
      reply.onFinish?.(sent);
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
          this.close(failure instanceof Error ? failure : error);
          return;
        }
      }
      this.close(error instanceof Error ? error : new Error(String(error)));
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
      const ts = typeof event.params?.ts === "number" ? event.params.ts : Date.now();
      this.sendEvent(SdkMethod.PONG, { ts });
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
      listener(event);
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
